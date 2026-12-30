// A profile's `params` (the temperature, a token limit, how much to think) go with each request to vLLM and Hyperbolic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createModel } from '../src/models/_model_map.js';
import { sendToolRequest } from '../src/models/_tool_request.js';

const turns = [{ role: 'user', content: 'hi' }];
const params = { temperature: 0.2, max_tokens: 500, chat_template_kwargs: { enable_thinking: false } };
const answer = { choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] };

test.beforeEach(t => { t.mock.method(console, 'log', () => {}); });

function vllm(given) {
    const model = createModel({ api: 'vllm', model: 'test-model', url: 'http://127.0.0.1:1/v1', params: given });
    const sent = [];
    model.vllm = { chat: { completions: { create: pack => { sent.push(pack); return Promise.resolve(answer); } } } };
    return { model, sent };
}

test('vLLM is sent the params, with text requests and with tools', async () => {
    const { model, sent } = vllm(params);
    assert.equal(await model.sendRequest(turns, 'system'), 'ok');
    await sendToolRequest(model, turns, 'system');
    assert.equal(sent.length, 2);
    for (const pack of sent) for (const [key, value] of Object.entries(params)) assert.deepEqual(pack[key], value, key);
    assert.equal(sent[0].stop, '***');
});

test('vLLM without params is asked with nothing more', async () => {
    const { model, sent } = vllm(undefined);
    await model.sendRequest(turns, 'system');
    assert.deepEqual(Object.keys(sent[0]).sort(), ['messages', 'model', 'stop']);
});

test('Hyperbolic is sent the params, in place of its own defaults', async t => {
    const key = process.env.HYPERBOLIC_API_KEY;
    process.env.HYPERBOLIC_API_KEY = 'test-key-not-used';
    t.after(() => { if (key === undefined) delete process.env.HYPERBOLIC_API_KEY; else process.env.HYPERBOLIC_API_KEY = key; });
    const sent = [];
    t.mock.method(globalThis, 'fetch', (_url, { body }) => {
        sent.push(JSON.parse(body));
        return Promise.resolve({ ok: true, json: () => Promise.resolve(answer) });
    });
    for (const given of [params, undefined])
        assert.equal(await createModel({ api: 'hyperbolic', model: 'test-model', params: given }).sendRequest(turns, 'system'), 'ok');
    const numbers = sent.map(pack => [pack.temperature, pack.max_tokens, pack.top_p]);
    assert.deepEqual(numbers, [[0.2, 500, 0.9], [0.7, 8192, 0.9]]);
    assert.deepEqual(sent[0].chat_template_kwargs, params.chat_template_kwargs);
});
