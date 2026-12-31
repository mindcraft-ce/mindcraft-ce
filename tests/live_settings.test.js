// A running agent takes up settings that changed: every one the spec calls `live`, all of a change or none of it, and
// with what the bot is doing left alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import shipped from '../settings.js';
import settings, { setSettings } from '../src/agent/settings.js';
import { DecisionService } from '../src/agent/decisions.js';
import { History } from '../src/agent/history.js';
import { LiveSettings, HANDLED } from '../src/agent/live_settings.js';
import { Prompter } from '../src/models/prompter.js';
import { Agent } from '../src/agent/agent.js';
import { getCommand } from '../src/agent/commands/index.js';
import { serverProxy } from '../src/agent/mindserver_proxy.js';
import { wholeModuleAgent, moduleListing } from './helpers/whole_module_agent.js';
import { tempDir } from './helpers/temp_dir.js';
import { SIGNED, strictProvider } from './helpers/strict_providers.js';
import { BrainAgent } from '../src/agent/agents/brain.js';
import { MessageQueue } from '../src/agent/message_queue.js';

const repository = process.cwd();
const spec = JSON.parse(readFileSync('src/mindcraft/public/settings_spec.json', 'utf8'));
const committed = structuredClone(shipped); // the agent's process lays an agent's settings over settings.js's own
for (const method of ['log', 'warn', 'error']) console[method] = () => {};
process.chdir(tempDir('live-settings-'));

const PROFILE = { name: 'Andy', model: 'ollama/first', embedding: false };
/** An agent playing under these settings, as `Agent.start` puts one together, on a stand-in bot. */
async function playing(changes = {}, profile = {}) {
    const given = { ...structuredClone(committed), world_id: 'home', num_examples: 1, world_memory: true, ...changes, profile: { ...PROFILE, ...profile } };
    setSettings(structuredClone(given));
    const agent = wholeModuleAgent({ modules: [] });
    agent.kernel.dispose();
    agent.liveSettings = new LiveSettings(agent);
    agent.prompter = new Prompter(agent, settings.profile);
    await agent.prompter.initExamples();
    agent.bot.modes.loadJson(agent.prompter.getInitModes()); // the modes are the process's: an earlier test may have switched them
    agent.history = new History(agent);
    agent.decisions = new DecisionService(agent, settings.decisions);
    agent.takeBlockedActions = Agent.prototype.takeBlockedActions;
    agent.takeBlockedActions();
    agent.feeds = 0;
    agent.startFeed = () => { agent.feeds++; };
    agent.count_id = 0;
    const { startModules, MODULES } = await import('../src/agent/modules.js');
    agent.kernel = startModules(agent, MODULES);
    const now = () => ({ ...structuredClone(given), profile: structuredClone(given.profile) });
    /** Changes settings (and keys of the profile), as the MindServer sends a change. */
    const change = (values, profileValues = {}) => {
        const next = { ...now(), ...values };
        Object.assign(next.profile, profileValues);
        return agent.liveSettings.apply(next, [...Object.keys(values), ...Object.keys(profileValues)]).then(() => { Object.assign(given, next); });
    };
    return { agent, change, end: () => agent.kernel.dispose() };
}

test('a setting read when it is needed is the new one everywhere, settings.js\'s own object included', async () => {
    const { agent, change, end } = await playing();
    await change({ max_commands: 7, block_place_delay: 5, narrate_behavior: false });
    assert.equal(settings.max_commands, 7);
    assert.equal(shipped.block_place_delay, 5);
    assert.equal(settings.profile, agent.prompter.profile, 'the profile stays the one object its holders have');
    assert.equal(agent.feeds, 0, 'what the change does not touch is left alone');
    end();
});

test('what the agent copied at its start is taken again', async () => {
    const { agent, change, end } = await playing();
    await change({ max_messages: 40, max_memory_chars: 900, blocked_actions: ['!stay'], restrict_to_inventory: true,
        decisions: { ...committed.decisions, enabled: true, timeout_ms: 1234 }, usage_budget: { usd_per_day: 2 } });
    assert.deepEqual([agent.history.max_messages, agent.history.summary_chunk_size, agent.history.max_memory_chars], [40, 30, 900]);
    assert.equal(getCommand('!stay', agent), undefined);
    assert.equal(agent.bot.restrict_to_inventory, true);
    assert.deepEqual([agent.decisions.enabled, agent.decisions.config.timeout_ms], [true, 1234]);
    assert.equal(agent.prompter.usage.config.usd_per_day, 2);
    end();
});

test('models and prompts change on the prompter in use, with its running state and what was spent kept', async () => {
    const { agent, change, end } = await playing();
    const { prompter } = agent;
    const { usage, pendingControllers } = prompter;
    usage.sessionCost = 3;
    const first = prompter.chat_model;
    await change({ brain_model: 'ollama/brain', num_examples: 3 }, { model: 'ollama/second', conversing: 'You are $NAME.' });
    assert.equal(agent.prompter, prompter);
    assert.notEqual(prompter.chat_model, first);
    assert.equal(prompter.chat_model.model_name, 'second');
    assert.equal(prompter.brain_model.model_name, 'brain');
    assert.equal(prompter.task_model, prompter.chat_model);
    assert.equal(prompter.convo_examples.select_num, 3);
    assert.equal(prompter.profile.conversing, 'You are $NAME.');
    assert.ok(prompter.profile.saving_memory, 'a prompt the profile leaves out is the base profile\'s');
    assert.deepEqual([prompter.usage, prompter.pendingControllers], [usage, pendingControllers]);
    assert.equal(prompter.usage.sessionCost, 3);
    assert.ok(usage.instrumented.has(prompter.chat_model), 'the new model is counted by the same meter');
    end();
});

test('a Brain whose model becomes another provider\'s goes on with its conversation', async () => {
    for (const key of ['ANTHROPIC_API_KEY', 'GEMINI_API_KEY']) process.env[key] ??= 'test-key-not-used';
    const { agent, change, end } = await playing({ use_function_calling: true, use_brain_agent: true, brain_model: 'google/gemini-test' }, { cooldown: 0 });
    agent.prompter.withFresh = messages => messages; // how the bot is comes from the world, which this one has none of
    const brain = new BrainAgent(agent, new MessageQueue());
    /** Puts a stand-in for its API behind the Brain's model, and has the Brain answer twice: a message, then a result. */
    const answers = async name => {
        const { model, sent } = strictProvider(name, [['wait']]);
        Object.assign(agent.prompter.brain_model, name === 'claude' ? { anthropic: model.anthropic } : { genAI: model.genAI });
        for (const message of ['Steve: hello', 'Go on.']) {
            const { operations } = await brain.processRequest('Steve', message);
            for (const call of operations) brain.recordToolResult(call, 'Waiting.');
        }
        return JSON.stringify(sent);
    };
    const signed = { claude: JSON.stringify(SIGNED.claude), gemini: SIGNED.gemini };
    assert.ok((await answers('gemini')).includes(signed.gemini));
    await change({ brain_model: 'anthropic/claude-test' });
    const toClaude = await answers('claude');
    assert.ok(toClaude.includes(signed.claude) && !toClaude.includes(signed.gemini));
    await change({ brain_model: 'google/gemini-test' });
    const toGemini = await answers('gemini');
    assert.ok(toGemini.includes(signed.gemini) && !toGemini.includes(signed.claude));
    assert.equal(brain.message_history.filter(turn => turn.role === 'assistant').length, 6, 'one conversation');
    end();
});

test('a limit that was reached holds the bot back no longer once it is raised, whatever else it was told', async () => {
    const { agent, change, end } = await playing({ usage_budget: { usd_per_session: 1 } });
    const { usage } = agent.prompter;
    usage.record({ usage: { cost: 1, prompt_tokens: 10 } });
    assert.throws(() => usage.assertAvailable());
    await change({ max_messages: 40 });
    assert.throws(() => usage.assertAvailable());
    await change({ usage_budget: { usd_per_session: 2, usd_per_day: null, tokens_per_hour: null } });
    assert.doesNotThrow(() => usage.assertAvailable());
    end();
});

test('replies without a price stop a limit in USD no longer once the prices are set', async () => {
    const { agent, change, end } = await playing({ usage_budget: { usd_per_session: 1 } });
    const { usage } = agent.prompter;
    usage.record({ usage: { prompt_tokens: 10 } });
    assert.throws(() => usage.assertAvailable());
    await change({ model_pricing: { input_per_million: 1, output_per_million: 1 } });
    assert.doesNotThrow(() => usage.assertAvailable());
    end();
});

test('replies without a price go on stopping a limit in USD after a change that is not of the models', async () => {
    const { agent, change, end } = await playing({ usage_budget: { usd_per_session: 1 } });
    const { usage } = agent.prompter;
    usage.record({ usage: { prompt_tokens: 10 } });
    await change({ num_examples: 2 }, { conversing: 'You are $NAME.' });
    assert.throws(() => usage.assertAvailable());
    await change({}, { model: 'ollama/second' });
    assert.doesNotThrow(() => usage.assertAvailable());
    end();
});

test('last_profile.json has the profile in use, never one that was refused', async t => {
    const { agent, change, end } = await playing();
    const kept = () => JSON.parse(readFileSync('bots/Andy/last_profile.json', 'utf8')).conversing;
    await change({}, { conversing: 'First.' });
    assert.equal(kept(), 'First.');
    t.mock.method(agent.liveSettings, '_renewModules', () => { throw new Error('no such map'); });
    await assert.rejects(change({}, { conversing: 'Second.' }), /no such map/);
    assert.equal(kept(), 'First.');
    end();
});

test('a prompt or an override taken out of the profile gives way to what stands behind it', async () => {
    const { agent, change, end } = await playing({}, { conversing: 'Mine.', use_rp_agent: !committed.use_rp_agent });
    await change({}, { conversing: undefined, use_rp_agent: undefined });
    assert.notEqual(agent.prompter.profile.conversing, 'Mine.');
    assert.equal(agent.prompter.profile.use_rp_agent, committed.use_rp_agent);
    end();
});

test('a feature switches on and off with its commands and modes, and the switches a player flipped stay as they were', async () => {
    const { agent, change, end } = await playing();
    agent.bot.modes.setOn('self_defense', false);
    agent.bot.modes.setOn('hunting', false);
    await change({ world_memory: false });
    assert.equal(getCommand('!recall', agent), undefined);
    assert.equal(agent.bot.modes.isOn('self_defense'), false);
    await change({ world_memory: true });
    assert.ok(getCommand('!recall', agent));
    assert.deepEqual([agent.bot.modes.isOn('self_defense'), agent.bot.modes.isOn('hunting')], [false, false]);
    end();
});

test('another base profile brings its prompts and its modes', async () => {
    const { agent, change, end } = await playing({ base_profile: 'survival' });
    assert.equal(agent.bot.modes.isOn('hunting'), true);
    await change({ base_profile: 'assistant' });
    const { modes } = JSON.parse(readFileSync(path.join(repository, 'profiles/defaults/assistant.json'), 'utf8'));
    for (const [name, on] of Object.entries(modes)) if (agent.bot.modes.exists(name)) assert.equal(agent.bot.modes.isOn(name), on, name);
    end();
});

test('the map is fed anew when its feed changes', async () => {
    const { agent, change, end } = await playing();
    await change({ cartography_enabled: true });
    await change({ topography_feed: 'off' });
    await change({ topography_max_chars: 500 });
    assert.equal(agent.feeds, 2);
    end();
});

test('the server is asked for another view distance, at once or as the bot joins', async () => {
    const { agent, change, end } = await playing();
    const asked = [];
    Object.assign(agent.bot, { settings: { viewDistance: 8 }, setSettings: given => asked.push(given) });
    await change({ bot_view_distance: 4 });
    assert.deepEqual([asked, agent.bot.settings.viewDistance], [[], 4], 'the settings are sent as it logs in');
    agent.joined = true;
    await change({ bot_view_distance: 0 });
    assert.deepEqual(asked, [{ viewDistance: 'far' }]);
    await change({ bot_view_distance: null });
    assert.deepEqual(asked[1], { viewDistance: 8 }, 'left empty, it is what a bot that starts with none gets');
    end();
});

test('a change that is wrong changes nothing, and says what is wrong', async () => {
    const { agent, change, end } = await playing();
    const before = [moduleListing(agent), JSON.stringify(settings)];
    const model = agent.prompter.chat_model;
    const wrong = [
        [{ max_messages: 40, fair_play: 'custom', fair_play_custom: { fly: true } }, {}, /Unknown fair_play_custom rule: fly/],
        [{ max_messages: 40, usage_budget: { usd_per_day: -1 } }, {}, /Invalid usage_budget\.usd_per_day/],
        [{ max_messages: 40, tool_narration_every: 0 }, {}, /positive integer cadence/],
        [{ max_messages: 40, decisions: { enabled: true, provider: 'nobody' } }, {}, /decisions\.provider/],
        [{ max_messages: 40, prompt_format: 'yaml' }, {}, /prompt_format must be/],
        [{ max_messages: 40, world_memory: false }, { model: 'nosuchprovider/x/y' }, /./],
    ];
    for (const [values, profile, reason] of wrong) {
        await assert.rejects(change(values, profile), reason, JSON.stringify(values));
        assert.deepEqual([moduleListing(agent), JSON.stringify(settings)], before);
        assert.equal(agent.history.max_messages, committed.max_messages);
        assert.equal(agent.prompter.chat_model, model);
    }
    end();
});

test('when a module can\'t be set up under the new settings, the old ones are back in force', async () => {
    const { agent, change, end } = await playing();
    const { kernel } = agent;
    kernel.add({ name: 'fussy', settings: ['live_log'], setup: ctx => { if (!ctx.config.live_log) throw new Error('needs a log'); } });
    const before = moduleListing(agent);
    await assert.rejects(change({ live_log: false, max_messages: 40 }, { model: 'ollama/second' }), /needs a log/);
    assert.equal(settings.live_log, true);
    assert.equal(moduleListing(agent), before);
    assert.equal(agent.prompter.chat_model.model_name, 'first');
    assert.equal(agent.history.max_messages, committed.max_messages);
    end();
});

test('a feature waits for the action under way; what no action depends on does not', async () => {
    const { agent, change, end } = await playing();
    let finish;
    const action = agent.actions.runAction('action:dig', () => new Promise(resolve => { finish = resolve; }));
    await new Promise(resolve => setTimeout(resolve, 20));
    await change({ max_messages: 40 });
    assert.equal(agent.history.max_messages, 40);
    let done = false;
    const change_ = change({ world_memory: false }).then(() => { done = true; });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(done, false);
    assert.ok(getCommand('!recall', agent));
    finish();
    assert.equal((await action).status, 'ok', 'the action ends as it would have');
    await change_;
    assert.equal(getCommand('!recall', agent), undefined);
    end();
});

test('a change that waits can be called off, and the next one is taken up as ever', async () => {
    const { agent, change, end } = await playing();
    let finish;
    const action = agent.actions.runAction('action:dig', () => new Promise(resolve => { finish = resolve; }));
    await new Promise(resolve => setTimeout(resolve, 20));
    const waiting = assert.rejects(change({ world_memory: false, max_messages: 40 }), /Called off/);
    await new Promise(resolve => setTimeout(resolve, 20));
    agent.liveSettings.callOff();
    await waiting;
    assert.deepEqual([settings.world_memory, agent.history.max_messages], [true, 15]);
    finish();
    assert.equal((await action).status, 'ok');
    assert.ok(getCommand('!recall', agent), 'nothing of it is done when the action ends');
    await change({ world_memory: false });
    assert.equal(getCommand('!recall', agent), undefined);
    end();
});

test('the browser view, which only watches, is switched in the middle of an action', async () => {
    const { agent, change, end } = await playing();
    let finish;
    const action = agent.actions.runAction('action:dig', () => new Promise(resolve => { finish = resolve; }));
    await new Promise(resolve => setTimeout(resolve, 20));
    await change({ render_bot_view: true });
    assert.equal(settings.render_bot_view, true);
    await change({ render_bot_view: false });
    finish();
    assert.equal((await action).status, 'ok');
    end();
});

test('an agent that is leaving takes nothing up, and its process leaves the change for the next start', async () => {
    const { agent, change, end } = await playing();
    const killed = [];
    agent.cleanKill = reason => killed.push(reason);
    agent.exit = Agent.prototype.exit;
    agent.leaveServer = async () => {};
    const { exit } = process;
    process.exit = () => {};
    const handlers = {};
    Object.assign(serverProxy, { socket: { on: (event, fn) => { handlers[event] = fn; }, emit() {} }, name: 'Andy', agent });
    serverProxy._registerSocketHandlers();
    void agent.actions.runAction('action:dig', () => new Promise(() => {}));
    await new Promise(resolve => setTimeout(resolve, 20));
    let answer = null;
    void handlers['apply-settings']({ ...structuredClone({ ...settings, world_memory: false }) }, ['world_memory'], given => { answer = given; });
    await new Promise(resolve => setTimeout(resolve, 20));
    await agent.exit(0, 'Stopped');
    await new Promise(resolve => setTimeout(resolve, 20));
    process.exit = exit;
    assert.equal(answer, null, 'the MindServer keeps it once the process is gone');
    assert.deepEqual(killed, []);
    void change;
    end();
});

test('whoever listens is told what changed, once it has', async () => {
    const { agent, change, end } = await playing();
    const told = [];
    agent.liveSettings.events.on('changed', ({ changed }) => told.push([changed, settings.max_messages]));
    await change({ max_messages: 40 });
    await assert.rejects(change({ prompt_format: 'yaml' }));
    assert.deepEqual(told, [[['max_messages'], 40]]);
    end();
});

// ---- What the spec says against what the code does ----

const sources = ['src/agent', 'src/models', 'src/utils'].flatMap(dir => readdirSync(path.join(repository, dir), { recursive: true })
    .filter(name => name.endsWith('.js')).map(name => path.join(dir, name)));
const linesOf = file => readFileSync(path.join(repository, file), 'utf8').split('\n');

test('no file keeps a live setting from the moment it was loaded', () => {
    const kept = sources.flatMap(file => linesOf(file).filter(line => /^(export )?(const|let|var) .*\bsettings\.\w+/.test(line) && !/=>/.test(line))
        .flatMap(line => [...line.matchAll(/\bsettings\.(\w+)/g)].map(([, key]) => key))
        .filter(key => spec[key]?.applies === 'live').map(key => `${file}: ${key}`));
    assert.deepEqual(kept, [], 'read it when it is needed');
});

test('a live setting an object keeps is taken again when it changes', () => {
    const kept = sources.flatMap(file => linesOf(file).filter(line => /\b(this|agent)(\.\w+)+ = .*\bsettings\b/.test(line))
        .flatMap(line => [...line.matchAll(/\bsettings\.(\w+)/g)].map(([, key]) => key))
        .filter(key => spec[key]?.applies === 'live' && !HANDLED.has(key)).map(key => `${file}: ${key}`));
    assert.deepEqual(kept, [], 'take it up in src/agent/live_settings.js, or read it when it is needed');
});

test('every setting that is handled is one the spec calls live', () => {
    assert.deepEqual([...HANDLED].filter(key => spec[key] && spec[key].applies !== 'live'), []);
});
