// A reply that can't be used does not end the job: the model is told what was wrong and asked again, twice at most.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sendToolRequest } from '../src/models/_tool_request.js';
import { BadReply } from '../src/models/bad_reply.js';
import { FRESH_HEADING } from '../src/models/prompt_layout.js';
import { Prompter } from '../src/models/prompter.js';
import { AgentSystem } from '../src/agent/agents/system.js';
import { setSettings } from '../src/agent/settings.js';

const root = process.cwd();
const temporary = mkdtempSync(path.join(tmpdir(), 'mindcraft-bad-reply-'));
test.before(() => process.chdir(temporary));
test.after(() => { process.chdir(root); rmSync(temporary, { recursive: true, force: true }); });
test.beforeEach(t => { t.mock.method(console, 'warn', () => {}); });

/** A reply of OpenAI's chat completions: words, and tool calls as [name, arguments as written, id]. */
const completion = (content, calls = [], { finish = calls.length ? 'tool_calls' : 'stop', ...message } = {}) => ({
    choices: [{ finish_reason: finish, message: { role: 'assistant', content, ...(calls.length ? { tool_calls: calls.map(([name, args = '{}', id = `${name}-1`]) => (
        { id, type: 'function', function: { name, arguments: args } })) } : {}), ...message } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
});
const TOOLS = [{ type: 'function', function: { name: 'stats', description: 'Stats', parameters: { type: 'object', properties: {} } } }];
const good = () => completion('', [['stats']]);

/** A model that answers each request with the next thing in `line`: a reply, an error to throw, or a function that gives one. */
function modelWith(line, prefix = 'stub') {
    const sent = [];
    return Object.assign(new (class { static prefix = prefix; })(), { model_name: 'test', sent, openai: { chat: { completions: { create: async pack => {
        sent.push(structuredClone(pack.messages));
        let next = line.shift();
        if (typeof next === 'function') next = await next();
        assert.ok(next, 'the model was asked more often than expected');
        if (next instanceof Error) throw next;
        return next;
    } } } } });
}

/** An agent with the real prompter and agent system on `model`, that stands still. */
function agentOn(model, profile = {}) {
    setSettings({ base_profile: 'assistant', num_examples: 0, blocked_actions: [], agent_max_steps: 8, agent_max_tool_calls: 10, tool_narration: 'none', host: 'local', port: 1 });
    const said = [], turns = [];
    const agent = {
        name: 'TestBot', blocked_actions: [], said, turns,
        bot: Object.assign(new EventEmitter(), { entity: { position: { x: 0, y: 64, z: 0 } }, game: { dimension: 'overworld' }, inventory: { items: () => [] } }),
        actions: { currentActionLabel: '', stop: () => Promise.resolve(), cancelResume() {} },
        history: { memory: '', getHistory: () => structuredClone(turns), save: () => Promise.resolve(),
            add: (name, content) => { turns.push({ role: name === 'TestBot' ? 'assistant' : name === 'system' ? 'system' : 'user', content }); return Promise.resolve(); } },
        routeResponse: (_to, text) => { said.push(text); return Promise.resolve(); },
    };
    const prompter = agent.prompter = new Prompter(agent, { name: 'TestBot', model: 'ollama/test', cooldown: 0, use_rp_agent: false, ...profile });
    prompter.replaceStrings = text => Promise.resolve(text);
    Object.assign(prompter, { chat_model: model, brain_model: model, task_model: model });
    agent.agentSystem = new AgentSystem(agent);
    return agent;
}
const isCorrection = turn => turn.role === 'user' && turn.content.startsWith('[Reply not used]');
/** What the model was told of its last reply, for each request but the first. */
const corrections = model => model.sent.slice(1).map(messages => messages.filter(isCorrection).map(turn => turn.content));
const ask = (model, tools = TOOLS) => agentOn(model).prompter.requestTools([{ role: 'user', content: 'Check your health' }], 'System.', tools);

test('each kind of unusable reply is told to the model in a line, and it is asked again', async () => {
    for (const [reply, told] of [
        [completion(''), /was empty.*call a tool/],
        [completion(null), /was empty/],
        [completion('<think>I could look at my health.</think>'), /was empty/],
        [completion('I will', [], { finish: 'length' }), /cut off.*one tool/],
        [completion('', [['stats', '{"a": ']]), /arguments of stats were not valid JSON \(.+\)/],
        [completion('', [['stats', '[1]']]), /arguments of stats were not a JSON object/],
        [completion('', [['', '{}', 'x']]), /had no name/],
        [completion('', [['stats', '{}', 'x'], ['stats', '{}', 'x']]), /the same ID/],
        [Object.assign(new Error('400 Failed to call a function'), { status: 400, error: { error: { code: 'tool_use_failed' } } }), /not in the form/],
        [Object.assign(new Error('Ollama status 500: error parsing tool call: raw=...'), { status: 500 }), /not in the form/],
    ]) {
        const model = modelWith([reply, good()]);
        const [, calls] = await ask(model);
        assert.equal(calls[0].name, 'stats');
        const [[line], ...more] = corrections(model);
        assert.match(line, told);
        assert.deepEqual(more, []);
    }
});

test('it is asked again twice at most, told of the latest reply alone, and then the request fails', async () => {
    const model = modelWith([completion(''), completion('x', [], { finish: 'length' }), completion(''), good()]);
    await assert.rejects(ask(model), /empty completion/);
    assert.equal(model.sent.length, 3);
    assert.deepEqual(corrections(model).map(lines => lines.length), [1, 1]);
    assert.match(corrections(model)[1][0], /cut off/);
});

test('blank arguments mean none', async () => {
    const [, calls] = await ask(modelWith([completion('', [['stats', '']])]));
    assert.deepEqual(calls[0].arguments, {});
});

test('a refusal, a failed request, a budget and a cancelled request are not asked again', async () => {
    for (const [reply, error] of [
        [completion('', [], { refusal: 'No.' }), /declined/],
        [Object.assign(new Error('401 wrong key'), { status: 401 }), /wrong key/],
        [Object.assign(new Error('over'), { code: 'budget_exhausted' }), /over/],
    ]) {
        const model = modelWith([reply, good()]);
        await assert.rejects(ask(model), error);
        assert.equal(model.sent.length, 1);
    }
    const model = modelWith([() => { agent.prompter.cancelPending('task'); return completion(''); }, good()]);
    const agent = agentOn(model);
    await assert.rejects(agent.prompter.requestTools([], 'System.', TOOLS));
    assert.equal(model.sent.length, 1);
});

test('a request that offers no tools is sent once: its asker decides what to do', async () => {
    const model = modelWith([completion(''), completion('hi')]);
    await assert.rejects(ask(model, []), BadReply);
    assert.equal(model.sent.length, 1);
});

test('the line comes after the tool results and before the live state, and the conversation stays as it was', async () => {
    const model = modelWith([completion(''), good()]);
    const history = [{ role: 'user', content: 'hi' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'a', type: 'function', function: { name: 'stats', arguments: '{}' } }] },
        { role: 'tool', name: 'stats', tool_call_id: 'a', content: 'Health 20' }];
    const before = structuredClone(history);
    await agentOn(model).prompter.requestTools(history, 'System.', TOOLS);
    const sent = model.sent[1];
    assert.deepEqual(sent.map(turn => turn.role), ['system', 'user', 'assistant', 'tool', 'user', 'user']);
    assert.ok(isCorrection(sent[4]) && sent[5].content.startsWith(FRESH_HEADING));
    assert.deepEqual(history, before);
});

test('the Task, the Brain and the single agent go on with their work, and the player hears nothing of it', async () => {
    const working = agentOn(modelWith([completion('', [['directTask', '{"objective":"Check your health"}']]), completion(''),
        completion('', [['taskDone', '{"summary":']]), completion('', [['taskDone', '{"summary":"Healthy"}']])]), { use_brain_agent: true });
    await working.agentSystem.handleMessage('Player', 'How are you?');
    await working.agentSystem.activeTask;
    assert.equal(working.agentSystem.lastDirective.outcome, 'done');

    const asked = agentOn(modelWith([completion(''), completion('', [['say', '{"message":"Fine."}']])]), { use_brain_agent: true });
    await asked.agentSystem.handleMessage('Player', 'How are you?');
    assert.deepEqual(asked.said, ['Fine.']);
    assert.equal(asked.agentSystem.brain.message_history.some(isCorrection), false);

    const single = agentOn(modelWith([completion('', [['stats', '{']]), completion('I am fine.')]));
    await single.agentSystem.handleMessage('Player', 'How are you?');
    assert.deepEqual(single.said, ['I am fine.']);
    assert.equal(single.turns.some(isCorrection), false);
});

test('a lone tab is a single agent\'s way to say nothing, as its prompt tells it: it is left at that', async () => {
    for (const [reply, prefix] of [['\t'], ['<think>Nobody asked me.</think>\n\t'], ['\t', 'qwen']]) {
        const model = modelWith([completion(reply)], prefix);
        const agent = agentOn(model);
        assert.equal(await agent.agentSystem.handleMessage('Player', 'ok'), false);
        assert.equal(model.sent.length, 1);
        assert.deepEqual([agent.said, agent.turns], [[], []], 'nothing is said, and no blank turn is kept');
    }
    const task = modelWith([completion('\t'), good()]);
    await ask(task);
    assert.equal(task.sent.length, 2, 'the Task has a job, and is asked to go on');
});

test('Claude\'s and Gemini\'s own words for a cut off or malformed reply are read the same way', async () => {
    const claude = reply => ({ model_name: 'claude-test', anthropic: { messages: { create: () => Promise.resolve(reply) } } });
    const gemini = candidate => ({ model_name: 'gemini-test', genAI: { models: { generateContent: () => Promise.resolve({ candidates: [candidate] }) } } });
    const send = provider => sendToolRequest(provider, [{ role: 'user', content: 'hi' }], 'System.', TOOLS);
    await assert.rejects(send(claude({ stop_reason: 'max_tokens', content: [] })), BadReply);
    await assert.rejects(send(claude({ stop_reason: 'end_turn', content: [] })), BadReply);
    await assert.rejects(send(claude({ stop_reason: 'refusal', content: [] })), error => !(error instanceof BadReply));
    await assert.rejects(send(gemini({ finishReason: 'MAX_TOKENS' })), BadReply);
    await assert.rejects(send(gemini({ finishReason: 'MALFORMED_FUNCTION_CALL', finishMessage: 'Malformed function call: stats(' })), error => error instanceof BadReply && /stats\(/.test(error.correction));
    await assert.rejects(send(gemini({ finishReason: 'SAFETY' })), error => !(error instanceof BadReply));
});
