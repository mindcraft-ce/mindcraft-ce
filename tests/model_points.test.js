// Each request a model is sent, as a point a module stands round (MODEL_CALL, src/models/points.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Prompter } from '../src/models/prompter.js';
import { UsageMeter } from '../src/models/usage.js';
import { setSettings } from '../src/agent/settings.js';
import { MODEL_CALL } from '../src/models/points.js';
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
