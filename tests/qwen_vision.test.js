import test from 'node:test';
import assert from 'node:assert/strict';
import { Qwen } from '../src/models/qwen.js';

test('Qwen sends the image and preserves it when shortening history', async () => {
    process.env.QWEN_API_KEY ??= 'test-key-not-used';
    const model = new Qwen('vision-model', undefined, { temperature: 0.2 });
    const requests = [];
    model.openai = { chat: { completions: { create: request => {
        requests.push(request);
        if (requests.length === 1) return Promise.reject(Object.assign(new Error('too long'), { code: 'context_length_exceeded' }));
        return Promise.resolve({ choices: [{ finish_reason: 'stop', message: { content: 'A view' } }] });
    } } } };
    const history = [{ role: 'user', content: 'old question' }, { role: 'assistant', content: 'answer' }, { role: 'user', content: 'look here' }];
    const original = structuredClone(history);

    assert.equal(await model.sendVisionRequest(history, 'Describe the image', Buffer.from('image')), 'A view');
    assert.deepEqual(history, original);
    assert.equal(requests.length, 2);
    for (const request of requests) {
        assert.equal(request.model, 'vision-model');
        assert.equal(request.temperature, 0.2);
        const content = request.messages.at(-1).content;
        assert.equal(request.messages.at(-1).role, 'user');
        assert.ok(content.some(part => part.type === 'text' && part.text.includes('look here')));
        assert.ok(content.some(part => part.type === 'text' && part.text === 'Describe the image'));
        assert.deepEqual(content.at(-1), { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,aW1hZ2U=' } });
    }
    assert.doesNotMatch(JSON.stringify(requests[1].messages), /old question/);
});

test('Qwen appends an image after an assistant turn', async () => {
    process.env.QWEN_API_KEY ??= 'test-key-not-used';
    const model = new Qwen('vision-model');
    let sent;
    model.openai = { chat: { completions: { create: request => {
        sent = request;
        return Promise.resolve({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] });
    } } } };
    await model.sendVisionRequest([{ role: 'assistant', content: 'answer' }], 'Describe', Buffer.from('image'));
    assert.equal(sent.messages.at(-2).role, 'assistant');
    assert.equal(sent.messages.at(-1).content.at(-1).type, 'image_url');
});
