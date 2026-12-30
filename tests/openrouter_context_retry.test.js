// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { OpenRouter } from '../src/models/openrouter.js';
import { sendToolRequest } from '../src/models/_tool_request.js';

// When the context is too long, OpenRouter (like the other providers) retries with the
// oldest turn dropped instead of returning the "brain disconnected" reply. Previously it
// threw "Context length exceeded" and its catch swallowed it, so a long conversation got
// no answer at all.
function openrouter(responder) {
    process.env.OPENROUTER_API_KEY ??= 'test-key-not-used';
    const model = new OpenRouter('test-model');
    const sent = [];
    model.openai = { chat: { completions: { create: async pack => {
        sent.push(pack.messages.map(m => m.content).join('|'));
        return responder(sent.length, pack);
    } } } };
    return { model, sent };
}

const tooLong = () => Object.assign(new Error('Context length exceeded'), { code: 'context_length_exceeded' });
const stop = () => ({ choices: [{ finish_reason: 'stop', message: { content: 'hello back' } }] });

test('a too-long context is retried with the oldest turn dropped', async () => {
    const { model, sent } = openrouter((n) => {
        if (n === 1) throw tooLong();
        return stop();
    });
    const turns = [
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'second' },
        { role: 'user', content: 'third' },
    ];
    const result = await model.sendRequest(turns, 'system');
    assert.equal(result, 'hello back');
    assert.equal(sent.length, 2, 'it asked twice');
    assert.doesNotMatch(sent[1], /first/, 'the retry dropped the oldest turn');
});

test('a single turn that is too long is not retried (would loop forever)', async () => {
    const { model, sent } = openrouter(() => { throw tooLong(); });
    const result = await model.sendRequest([{ role: 'user', content: 'only' }], 'system');
    assert.equal(result, 'My brain disconnected, try again.');
    assert.equal(sent.length, 1, 'no retry when there is nothing to drop');
});

test('an ordinary error still returns the disconnected reply', async () => {
    const { model } = openrouter(() => { throw new Error('network blew up'); });
    const result = await model.sendRequest([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'yo' }], 'system');
    assert.equal(result, 'My brain disconnected, try again.');
});

test('a profile\'s params go with every request', async () => {
    const packs = [];
    const model = new OpenRouter('test-model', undefined, { max_tokens: 500, reasoning: { effort: 'low' } });
    model.openai = { chat: { completions: { create: pack => { packs.push(pack); return Promise.resolve(stop()); } } } };
    await model.sendRequest([{ role: 'user', content: 'hi' }], 'system');
    await model.sendVisionRequest([{ role: 'user', content: 'hi' }], 'system', Buffer.from([1]));
    await sendToolRequest(model, [{ role: 'user', content: 'hi' }], 'system');
    assert.equal(packs.length, 3);
    for (const pack of packs) assert.deepEqual([pack.max_tokens, pack.reasoning], [500, { effort: 'low' }]);
    assert.equal(packs[0].stop, '***');
});
