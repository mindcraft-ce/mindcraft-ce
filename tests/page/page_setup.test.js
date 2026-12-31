// What keeps a bot from playing as its settings say (src/mindcraft/setup_check.js), and trying a model before it is
// used (src/mindcraft/try_models.js, src/models/model_test.js). No model is asked anything: a small server stands in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import rootSettings from '../../settings.js';
import { PROVIDER_KEYS, answersHttp, checkSetup, modelsOf } from '../../src/mindcraft/setup_check.js';
import { tryModels } from '../../src/mindcraft/try_models.js';
import { until } from '../helpers/brain_at_work.js';
import { pageServer } from '../helpers/page_server.js';
import { panels, text } from '../helpers/panels.js';

const all = { haveKey: () => true, answersHttp: async () => true, answersPing: async () => true };
const bot = (profile = {}, settings = {}) => ({ ...rootSettings, host: 'localhost', port: 55916, ...settings, profile: { name: 'Andy', model: 'openai/gpt-5', ...profile } });
const idsOf = async (settings, probes = {}, options = {}) => (await checkSetup(settings, { probes: { ...all, ...probes }, ...options })).map(problem => problem.id);

test('a bot whose settings hold together has nothing to be told', async () => {
    assert.deepEqual(await idsOf(bot()), []);
    for (const file of ['andy.json', 'profiles/openrouter.json', 'profiles/ollama.json'].filter(name => { try { readFileSync(name); return true; } catch { return false; } }))
        assert.deepEqual(await idsOf(bot(JSON.parse(readFileSync(file, 'utf8')))), [], file);
});

test('a missing key is told once for all the models that need it, with where to put it', async () => {
    const [problem, ...more] = await checkSetup(bot({ embedding: 'openai' }, { use_brain_agent: true, task_model: 'anthropic/claude' }), { probes: { ...all, haveKey: name => name === 'ANTHROPIC_API_KEY' } });
    assert.equal(problem.id, 'key:OPENAI_API_KEY');
    assert.match(problem.what, /^model uses openai, and there is no OPENAI_API_KEY\.$/);
    assert.match(problem.fix, /keys\.json/);
    assert.deepEqual(more, []);
    assert.deepEqual(await idsOf(bot({ model: 'azure/x' }), { haveKey: name => name === 'AZURE_OPENAI_API_KEY' }), []);
});

test('a model server of one\'s own and the game\'s server are asked, each in its way, and a bot in the game is not asked again', async () => {
    const asked = [];
    const probes = { answersHttp: async url => { asked.push(url); return false; }, answersPing: async (...to) => { asked.push(to); return false; } };
    assert.deepEqual(await idsOf(bot({ model: { api: 'ollama', model: 'q', url: 'http://10.0.0.5:11434' } }), probes), ['server:http://10.0.0.5:11434', 'game']);
    assert.deepEqual(await idsOf(bot({ model: 'lmstudio/x' }, { port: 25565 }), probes), ['server:http://localhost:1234/v1', 'game']);
    assert.deepEqual(asked, ['http://10.0.0.5:11434', ['localhost', 55916], 'http://localhost:1234/v1', ['localhost', 25565]]);
    assert.deepEqual(await idsOf(bot(), probes, { inGame: true }), []);
    assert.deepEqual(await idsOf(bot({}, { port: -1 }), probes), [], 'a port that is still to be found');
});

test('vision, a limit in USD and decisions that can\'t work as they are set are told', async () => {
    assert.deepEqual(await idsOf(bot({}, { allow_vision: true, fair_play: 'strict' })), ['vision'], 'fair play turns the camera off');
    assert.deepEqual(await idsOf(bot({}, { allow_vision: true, fair_play: 'off' })), []);
    assert.deepEqual(await idsOf(bot({ model: 'deepseek/x' }, { allow_vision: true, fair_play: 'off' })), ['vision']);
    assert.deepEqual(await idsOf(bot({ model: 'deepseek/x', vision_model: 'openai/gpt-5' }, { allow_vision: true, fair_play: 'off' })), []);
    const usage_budget = { usd_per_day: 1 };
    assert.deepEqual(await idsOf(bot({}, { usage_budget })), ['price']);
    assert.deepEqual(await idsOf(bot({ model: 'openrouter/a/b' }, { usage_budget })), []);
    assert.deepEqual(await idsOf(bot({}, { usage_budget, model_pricing: { input_per_million: 1, output_per_million: 2 } })), []);
    assert.deepEqual(await idsOf(bot({}, { decisions: { enabled: true, provider: 'typesafe' } }), { haveKey: name => name !== 'TYPESAFE_API_KEY' }), ['decisions']);
    assert.deepEqual(await idsOf(bot({ model: 'nonsense' })), ['model:model']);
});

test('the keys it looks for are the ones the providers ask for', () => {
    for (const file of readdirSync('src/models').filter(name => name.endsWith('.js'))) {
        const source = readFileSync(`src/models/${file}`, 'utf8');
        for (const [, prefix] of source.matchAll(/^\s*static\s+prefix\s*=\s*['"]([^'"]+)['"]/gm)) {
            const optional = new Set([...source.matchAll(/hasKey\('([A-Z_]+)'\)/g)].map(([, name]) => name));
            const needed = [...new Set([...source.matchAll(/getKey\(['"]([A-Z_]+)['"]\)/g)].map(([, name]) => name))].filter(name => !optional.has(name));
            assert.deepEqual(PROVIDER_KEYS[prefix] ?? null, needed[0] ?? null, prefix);
        }
    }
});

test('an address with nobody there says no', async () => {
    assert.equal(await answersHttp('http://127.0.0.1:1', 500), false);
});

/** A model server that speaks OpenAI's API, as LM Studio does, and answers what it is told to. */
async function modelServer(t, answer) {
    const asked = [];
    const server = createServer((request, response) => {
        let body = '';
        request.on('data', data => { body += data; });
        request.on('end', () => {
            asked.push(JSON.parse(body));
            const [status, reply] = answer(asked.at(-1));
            response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
        });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    return { asked, model: { api: 'lmstudio', model: 'tiny', url: `http://127.0.0.1:${server.address().port}/v1` } };
}
const usage = { prompt_tokens: 100, completion_tokens: 20 };

test('a model is tried through its provider with one tool offered, once however many settings name it', async t => {
    const { asked, model } = await modelServer(t, () => [200, { choices: [{ message: { content: '', tool_calls: [{ id: 'a', function: { name: 'holdItem', arguments: '{"item":"stone_pickaxe"}' } }] } }], usage }]);
    const results = await tryModels(bot({ model, embedding: 'openai' }, { use_brain_agent: true, task_model: model, model_pricing: { input_per_million: 1, output_per_million: 5 } }));
    assert.equal(results.length, 1);
    const [{ settings, name, answered, tool, cost, tokens, error, ms }] = results;
    assert.deepEqual([settings, name, answered, tool, cost, tokens, error], [['model', 'task_model'], 'lmstudio/tiny', true, true, 0.0002, 120, null]);
    assert.ok(ms >= 0);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].tools.length, 1);
});

test('one that only talks, one that fails and one with no key each say so, and no key is shown', async t => {
    process.env.PAGE_SETUP_API_KEY = 'sk-setup-0123456789';
    delete process.env.XAI_API_KEY;
    t.after(() => { delete process.env.PAGE_SETUP_API_KEY; });
    const talks = await modelServer(t, () => [200, { choices: [{ message: { content: 'I would hold the pickaxe.' } }], usage }]);
    const fails = await modelServer(t, () => [400, { error: { message: 'model tiny not found for key sk-setup-0123456789' } }]);
    const results = await tryModels(bot({ model: talks.model }, { use_brain_agent: true, task_model: fails.model, rp_model: 'xai/grok', brain_model: 'nonsense' }));
    const by = name => results.find(result => result.settings.includes(name));
    assert.deepEqual([by('model').answered, by('model').tool, by('model').text, by('model').cost], [true, false, 'I would hold the pickaxe.', null]);
    assert.match(by('task_model').error, /model tiny not found for key \[secret\]/);
    assert.match(by('rp_model').error, /XAI_API_KEY/);
    assert.match(by('brain_model').error, /Unknown model: nonsense/);
    assert.doesNotMatch(JSON.stringify(results), /sk-setup/);
});

test('the MindServer asks no model until the page does, and tells whose problem is whose', async t => {
    let tests = 0;
    const server = await pageServer(t, { checkSetup: async (settings, { inGame }) => [{ id: 'x', what: `${settings.profile.name} ${inGame}`, fix: 'fix it' }],
        tryModels: async settings => { tests++; return [{ settings: ['model'], name: settings.profile.model }]; } });
    const page = await server.page(), socket = await server.bot('Andy');
    assert.deepEqual(await page.ask('get-setup'), { problems: [{ agent: 'Andy', id: 'x', what: 'Andy true', fix: 'fix it' }] });
    assert.equal(tests, 0);
    assert.deepEqual(await page.ask('test-models', bot({ model: 'a/b' })), { results: [{ settings: ['model'], name: 'a/b' }] });
    assert.match((await page.ask('test-models', {})).error, /profile/);
    assert.match((await socket.ask('test-models', bot())).error, /Unauthorized/);
    assert.equal(tests, 1);
});

test('who asks while a check is running gets the answer of one begun after that', async t => {
    let key = 'missing';
    const open = [];
    const server = await pageServer(t, { checkSetup: () => { const id = key; return new Promise(resolve => open.push(() => resolve([{ id, what: '', fix: '' }]))); } });
    const page = await server.page();
    await server.bot('Andy');
    const before = page.ask('get-setup');
    await until(() => open.length === 1);
    key = 'there';
    const after = page.ask('get-setup'), again = page.ask('get-setup');
    await page.ask('get-settings', 'Andy'); // both have been heard
    open[0]();
    await until(() => open.length === 2);
    open[1]();
    const ids = await Promise.all([before, after, again].map(async asked => (await asked).problems.map(problem => problem.id)));
    assert.deepEqual(ids, [['missing'], ['there'], ['there']]);
    assert.equal(open.length, 2, 'one more check for all that asked meanwhile');
});

test('every model a bot makes as it starts is looked at, those for what is off too, and only what is asked costs', async () => {
    const named = bot({ embedding: 'openai', code_model: 'xai/grok', vision_model: 'google/gemini-x', rp_model: 'groq/x' }, { use_brain_agent: false });
    assert.deepEqual(modelsOf(named).map(({ role, asked }) => [role, asked]), [['chat', true], ['rp', false], ['code', false], ['vision', false], ['embedding', true]]);
    const [problem, ...more] = await checkSetup(named, { probes: { ...all, haveKey: name => name !== 'XAI_API_KEY' } });
    assert.match(problem.what, /^code_model uses xai, and there is no XAI_API_KEY\. The bot can't start without it/);
    assert.deepEqual(more, []);
    const off = bot({ model: 'openrouter/a/b', code_model: 'ollama/x', vision_model: 'openai/gpt-5' }, { usage_budget: { usd_per_day: 1 } });
    assert.deepEqual(await idsOf(off, { answersHttp: async () => false }), [], 'a server or a price is not wanted of one that is never asked');
});

test('the models of the roster that the bot goes to by itself are looked at like the others', async () => {
    const model_selection = { enabled: true, default_task_model: '', fallback_model: 'spare', check_in_model: 'cheap', models: [
        { id: 'spare', model: 'xai/grok', pricing: { input_per_million: 1, output_per_million: 1 } }, { id: 'cheap', model: 'openrouter/a/c' }, { id: 'other', model: 'groq/x' }] };
    const roster = bot({ model: 'openrouter/a/b' }, { model_selection, usage_budget: { usd_per_day: 1 } });
    assert.deepEqual(modelsOf(roster).map(model => model.setting), ['model', 'model_selection.fallback_model', 'model_selection.check_in_model']);
    assert.deepEqual(await idsOf(roster, { haveKey: name => name !== 'XAI_API_KEY' }), ['key:XAI_API_KEY']);
    assert.deepEqual(await idsOf(roster), [], 'its own pricing is a price');
    assert.deepEqual(modelsOf(bot({}, { model_selection: { ...model_selection, enabled: false } })).map(model => model.role), ['chat']);
});

test('what a test came to is said in words: fit to play, only talking, or not working', () => {
    const { testedHTML } = panels(['testedHTML'], {}, 'panels_setup.js');
    const result = { settings: ['model'], name: 'a/b', answered: true, tool: true, text: '', ms: 2100, cost: 0.00021, tokens: 120, error: null };
    assert.equal(text(testedHTML(result)), 'a/b model It answered and called the tool. 2.1 s · $0.00021');
    assert.match(text(testedHTML({ ...result, tool: false, text: 'I <b>hold</b> it', cost: null })), /did not call the tool it was given: "I <b>hold<\/b> it" 2\.1 s · 120 tokens, price not known$/);
    assert.match(testedHTML({ ...result, answered: false, tool: null, error: 'No key.' }), /tested bad/);
    assert.match(text(testedHTML({ ...result, tool: null })), /use_function_calling to false/);
});

test('the Test button comes back when the connection is lost while it waits', () => {
    let answer;
    const box = {}, button = {};
    const { testModels } = panels(['testModels'], { byId: () => box, readForm: () => ({}), readProfileForm: () => ({}), TEST_MS: 1,
        socket: { timeout: () => ({ emit: (_event, _settings, then) => { answer = then; } }) }, testedHTML: () => '' }, 'panels_setup.js');
    testModels('agent', button);
    assert.equal(button.disabled, true);
    answer(new Error('timed out'));
    assert.equal(button.disabled, false);
    assert.match(box.innerHTML, /No answer/);
});

test('an embedding that can\'t be read is no problem: the bot plays with its chat provider\'s', async () => {
    assert.deepEqual(modelsOf(bot({ embedding: 'none' })).map(model => model.role), ['chat']);
    assert.ok(modelsOf(bot({ model: 'none' }))[0].error, 'a chat model that can\'t be is one');
});
