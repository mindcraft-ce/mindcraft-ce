// What the agent asks of models, at the points a module can stand at (src/models/points.js): each request a model is
// sent (MODEL_CALL), and what a module adds to what it is told (INSTRUCTIONS, SITUATION).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Prompter } from '../src/models/prompter.js';
import { UsageMeter } from '../src/models/usage.js';
import { setSettings } from '../src/agent/settings.js';
import { INSTRUCTIONS, MODEL_CALL, SITUATION } from '../src/models/points.js';
import { CodeAgent } from '../src/agent/agents/code.js';
import { ExecutorCodeAgent } from '../src/agent/agents/executor.js';
import { TaskAgent } from '../src/agent/agents/task.js';
import { attach } from './helpers/attach.js';

// A model whose every answer is scripted, and that reports its token counts as a provider does.
class Scripted {
    static prefix = 'scripted';
    constructor() { this.model_name = 'scripted-1'; this.params = { temperature: 0.2 }; }
    async sendToolRequest(history) {
        const response = ['<think>hm</think>Hello.', [{ id: 't1', name: 'stats', arguments: {} }]];
        response.usage = { prompt_tokens: 10, completion_tokens: 2 };
        this.history = history;
        return response;
    }
    async sendRequest() { return 'A plain answer.'; }
    // A picture request that sends a plain one of its own, as some providers do.
    async sendVisionRequest(turns, system) { return await this.sendRequest(turns, system); }
}

function agentWithBot() {
    return { name: 'TestBot', bot: Object.assign(new EventEmitter(), { modes: { behavior_log: '' }, entity: { position: { x: 0, y: 64, z: 0 } }, inventory: { items: () => [] } }) };
}

test('a native tool request runs MODEL_CALL once, with the request as the model is given it, and answers the raw reply', async t => {
    t.after(() => setSettings({}));
    setSettings({ base_profile: 'assistant', num_examples: 0, blocked_actions: [] });
    const agent = agentWithBot();
    const prompter = new Prompter(agent, { name: 'TestBot', model: 'ollama/test', cooldown: 0 });
    agent.prompter = prompter;
    prompter.replaceStrings = async part => `${part} read`;
    const model = new Scripted();
    const seen = [];
    attach(agent, ctx => ctx.intercept(MODEL_CALL, 'record', async (next, request, send) => {
        seen.push(request);
        const answer = await next(request, send);
        seen.push(answer);
        return answer;
    }));
    const messages = [{ role: 'user', content: 'Player: hi' }];
    const tools = [{ type: 'function', function: { name: 'stats', description: '', parameters: { type: 'object', properties: {} } } }];
    const [text, calls] = await prompter.requestTools(messages, 'System.', tools, null, model, 'task', { fresh: ['$STATS'] });

    assert.equal(text, 'Hello.', 'the caller gets the reply without its thinking');
    assert.deepEqual(calls.map(call => call.name), ['stats']);
    assert.equal(seen.length, 2);
    const [request, answer] = seen;
    assert.equal(answer[0], '<think>hm</think>Hello.', 'MODEL_CALL answers the reply as it came back');
    assert.deepEqual([request.role, request.kind, request.model, request.system, request.tools], ['task', 'tools', model, 'System.', tools]);
    assert.equal(request.messages, messages);
});

test('a plain completion goes through MODEL_CALL under the role it runs in, once, however the provider sends it', async () => {
    const agent = agentWithBot();
    const meter = new UsageMeter({}, { agent });
    const model = meter.instrument(new Scripted());
    const seen = [];
    attach(agent, ctx => ctx.observe(MODEL_CALL, ({ args: [request], result }) => seen.push([request.role, request.kind, request.system, result])));
    assert.equal(await meter.run('summary', () => model.sendRequest([], 'Summarize.')), 'A plain answer.');
    const picture = Buffer.from([1, 2, 3]);
    // The picture request's own plain request is part of it, not a request of its own.
    assert.equal(await meter.run('vision', () => model.sendVisionRequest([], 'Describe.', picture)), 'A plain answer.');
    assert.equal(await model.sendRequest([], 'No role.'), 'A plain answer.');
    assert.deepEqual(seen, [['summary', 'text', 'Summarize.', 'A plain answer.'], ['vision', 'text', 'Describe.', 'A plain answer.'],
        ['text', 'text', 'No role.', 'A plain answer.']]);
});

// An agent whose prompter asks one scripted model, whoever asks. Every part of a template reads as its own name, so a
// test sees what was filled in and what was not.
function promptingAgent(profile = {}) {
    setSettings({ base_profile: 'assistant', num_examples: 0, blocked_actions: [] });
    const agent = Object.assign(agentWithBot(), { blocked_actions: [] });
    const prompter = new Prompter(agent, { name: 'TestBot', model: 'ollama/test', cooldown: 0, conversing: 'Talk.', coding: 'Code.', brain_agent: 'Plan.',
        rp_agent: 'Voice.', task_agent: 'Work.', ...profile });
    prompter.replaceStrings = part => Promise.resolve(part.replace(/^\$(\w+)$/, '$1 read'));
    const sent = [];
    const model = {
        model_name: 'scripted-1',
        sendRequest: (turns, system) => { sent.push({ turns, system }); return Promise.resolve('ok'); },
        sendToolRequest: (turns, system) => { sent.push({ turns, system }); return Promise.resolve(['ok', []]); },
    };
    for (const key of ['chat_model', 'code_model', 'brain_model', 'task_model', 'rp_model']) prompter[key] = model;
    return { agent: Object.assign(agent, { prompter }), prompter, sent };
}
const TURNS = [{ role: 'user', content: 'Player: hi' }];

test('what a module adds to the instructions is in the system prompt of every role, as it is written', async t => {
    t.after(() => setSettings({}));
    const { agent, prompter, sent } = promptingAgent();
    attach(agent, ctx => ctx.intercept(INSTRUCTIONS, 'notes', (next, text, role) => next(`${text}\n[for ${role}: $STATS]`, role)));
    for (const role of ['conversation', 'brain', 'rp']) await prompter.handleRequest(role, TURNS, []);
    await prompter.promptConvo(TURNS);
    await prompter.promptCoding(TURNS);
    const roles = ['conversation', 'brain', 'rp', 'conversation', 'coding'];
    assert.deepEqual(sent.map(({ system }) => system.match(/\[for .*\]/)?.[0]), roles.map(role => `[for ${role}: $STATS]`));
    assert.match((await prompter.layoutRequest('Work.', [], null, { role: 'task' })).system, /^Work\.\n\[for task/);
});

test('the agents that write code are told what a module adds too, as coding', async t => {
    t.after(() => setSettings({}));
    const { agent, prompter, sent } = promptingAgent({ executor_agent: 'Run.', code_agent: 'Make a tool.' });
    setSettings({ base_profile: 'assistant', num_examples: 0, blocked_actions: [], allow_insecure_coding: true });
    // An answer that says it is not finished, so nothing is run.
    const unfinished = JSON.stringify({ is_complete: false, function_body: '' });
    prompter.code_model.sendToolRequest = (turns, system) => { sent.push({ turns, system }); return Promise.resolve([unfinished, []]); };
    attach(agent, ctx => {
        ctx.intercept(INSTRUCTIONS, 'notes', (next, text, role) => next(`${text}\n[for ${role}]`, role));
        ctx.intercept(SITUATION, 'facts', (next, role) => [...next(role), `Told to ${role}.`]);
    });
    await new ExecutorCodeAgent(agent).executeTask('Look around', '');
    await new CodeAgent(agent).generateAugment({ augment_name: 'probe', description: 'A probe.', parameters: [], task_context: 'test' });
    assert.deepEqual([...new Set(sent.map(({ system }) => system))], ['Run.\n[for coding]', 'Make a tool.\n[for coding]']);
    for (const { turns } of sent) assert.match(turns.at(-1).content, /Told to coding\.$/);
});

test('a Task whose profile has no template of its own is told what a module adds', async t => {
    t.after(() => setSettings({}));
    const { agent, prompter, sent } = promptingAgent({ task_agent: '' });
    prompter.task_model.sendToolRequest = (turns, system) => { sent.push({ turns, system }); return Promise.reject(new Error('enough')); };
    attach(agent, ctx => ctx.intercept(INSTRUCTIONS, 'notes', (next, text, role) => next(`${text}\n[for ${role}]`, role)));
    await assert.rejects(new TaskAgent(agent).performTask('Dig a hole'), /enough/);
    assert.match(sent[0].system, /\[for task\][^]*Objective: Dig a hole/);
});

test('how things stand goes out last with a native tool request, afresh each time, and is never kept', async t => {
    t.after(() => setSettings({}));
    const { agent, prompter, sent } = promptingAgent();
    let minutes = 3;
    attach(agent, ctx => ctx.intercept(SITUATION, 'facts', (next, role) => role === 'rp' ? next(role) : [...next(role), `Night in ${minutes--} minutes.`]));
    const turns = [...TURNS];
    await prompter.handleRequest('conversation', turns, []);
    await prompter.requestTools(turns, 'Work.', [], null, prompter.task_model, 'task');
    await prompter.handleRequest('rp', turns, []);
    const [talk, work, voice] = sent.map(request => request.turns.at(-1).content);
    assert.match(talk, /INVENTORY read\nNight in 3 minutes\.$/);
    assert.match(work, /Night in 2 minutes\.$/);
    assert.match(voice, /INVENTORY read$/, 'a role it has nothing for is told nothing');
    assert.deepEqual(turns, TURNS);
    assert.doesNotMatch(sent[0].system, /Night/);
});

test('a text request is told how things stand where its template says so', async t => {
    t.after(() => setSettings({}));
    const { agent, prompter, sent } = promptingAgent({ use_function_calling: false, conversing: 'Talk.', coding: 'Code.\n$SITUATION' });
    attach(agent, ctx => ctx.intercept(SITUATION, 'facts', (next, role) => [...next(role), `Told to ${role}.`]));
    await prompter.promptConvo(TURNS);
    await prompter.promptCoding(TURNS);
    assert.deepEqual(sent[0].turns, TURNS);
    assert.match(sent[1].turns.at(-1).content, /Told to coding\.$/);
});

test('with no module at either point a request is as it was written', async t => {
    t.after(() => setSettings({}));
    const { prompter, sent } = promptingAgent();
    await prompter.handleRequest('conversation', TURNS, []);
    assert.equal(sent[0].system, 'Talk.');
    assert.match(sent[0].turns.at(-1).content, /STATS read\nINVENTORY read$/);
});
