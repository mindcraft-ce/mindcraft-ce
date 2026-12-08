// SPDX-License-Identifier: CC0-1.0
// On an OpenAI-compatible endpoint, the stop sequence is left out only for the OpenAI models that refuse
// one (the o-series reasoning models and GPT-5), whatever provider prefix the endpoint puts on the name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GPT } from '../src/models/gpt.js';

async function requestFor(model) {
    const gpt = Object.create(GPT.prototype);
    Object.assign(gpt, { model_name: model, url: 'http://127.0.0.1:1/v1', params: {} });
    let sent = null;
    gpt.openai = { chat: { completions: { create: async pack => {
        sent = pack;
        return { choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] };
    } } } };
    const originalLog = console.log;
    console.log = () => {};
    try {
        await gpt.sendRequest([{ role: 'user', content: 'hi' }], 'system', '***');
    } finally {
        console.log = originalLog;
    }
    return sent;
}

test('models that take a stop sequence are sent one', async () => {
    for (const model of ['qwen2.5', 'qwen2.5:14b', 'gemini-2.5-flash', 'google/gemini-2.5-pro', 'llama3.1:405b',
        'qwen3:35b', 'gpt-4o', 'gpt-4.1-mini', 'mistral-small3.1', 'deepseek-v3.1', 'yolo3', 'phi4']) {
        assert.equal((await requestFor(model)).stop, '***', model);
    }
});

test('OpenAI reasoning models and GPT-5 are sent none, with or without a provider prefix', async () => {
    for (const model of ['o1', 'o1-mini', 'o3', 'o3-mini', 'o4-mini', 'gpt-5', 'gpt-5-mini', 'gpt-5.4-mini',
        'openai/gpt-5', 'openai/o3-mini', 'azure:gpt-5-nano']) {
        assert.equal('stop' in await requestFor(model), false, model);
    }
});
