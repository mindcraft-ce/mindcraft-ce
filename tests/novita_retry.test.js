// SPDX-License-Identifier: CC0-1.0
// When Novita says the conversation is too long, the provider tries again without the oldest turn. The
// retry called sendRequest as a bare name, which isn't defined in that module, so it threw instead.
// No request leaves the machine: the API client is replaced before any call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Novita } from '../src/models/novita.js';
import { withoutThinking } from '../src/models/thinking.js';

test('a request that is too long is retried with the oldest turn left out', async () => {
    process.env.NOVITA_API_KEY ??= 'test-key-not-used';
    const novita = new Novita('some-model');
    const sent = [];
    novita.openai = { chat: { completions: { create: async pack => {
        sent.push(pack.messages.map(m => m.content).join('|'));
        if (sent.length === 1) throw Object.assign(new Error('too long'), { code: 'context_length_exceeded' });
        return { choices: [{ finish_reason: 'stop', message: { content: 'shorter worked' } }] };
    } } } };
    const turns = [{ role: 'user', content: 'one' }, { role: 'assistant', content: 'two' }, { role: 'user', content: 'three' }];
    assert.equal(await novita.sendRequest(turns, 'system'), 'shorter worked');
    assert.equal(sent.length, 2, 'it asked twice');
    assert.match(sent[0], /one/);
    assert.doesNotMatch(sent[1], /one/, 'the second time without the oldest turn');
});

// Novita (like other OpenAI-compatible reasoning providers) can return a chain of thought
// inside <think> tags. The answer must never include that reasoning. The previous manual
// substring stripping mangled an unfinished block (it kept a fragment of the tag and the
// text after it); a complete block is removed and an unfinished one drops everything from
// its opening tag onward.
test('novita strips a complete reasoning block from the answer', async () => {
    process.env.NOVITA_API_KEY ??= 'test-key-not-used';
    const novita = new Novita('some-model');
    novita.openai = { chat: { completions: { create: async () => ({
        choices: [{ finish_reason: 'stop', message: { content: 'Sure.<think>let me think</think>The answer is 42.' } }]
    }) } } };
    assert.equal(withoutThinking(await novita.sendRequest([{ role: 'user', content: 'hi' }], 'system')), 'Sure.The answer is 42.');
});

test('novita drops an unfinished reasoning block instead of mangling it', async () => {
    process.env.NOVITA_API_KEY ??= 'test-key-not-used';
    const novita = new Novita('some-model');
    novita.openai = { chat: { completions: { create: async () => ({
        choices: [{ finish_reason: 'stop', message: { content: 'I think<think>this never closed' } }]
    }) } } };
    // The old code returned 'I think> this never closed' fragment; the answer must be just the part before the block.
    assert.equal(withoutThinking(await novita.sendRequest([{ role: 'user', content: 'hi' }], 'system')), 'I think');
});

test('novita leaves an ordinary answer untouched', async () => {
    process.env.NOVITA_API_KEY ??= 'test-key-not-used';
    const novita = new Novita('some-model');
    novita.openai = { chat: { completions: { create: async () => ({
        choices: [{ finish_reason: 'stop', message: { content: '  plain answer  ' } }]
    }) } } };
    assert.equal(await novita.sendRequest([{ role: 'user', content: 'hi' }], 'system'), 'plain answer');
});
