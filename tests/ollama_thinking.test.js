// SPDX-License-Identifier: CC0-1.0
// A thinking model's answer is what it leaves outside its reasoning. An empty answer is asked for again,
// and only the last try falls back to the reasoning, which can hold half-formed commands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ollama } from '../src/models/ollama.js';

function ollamaAnswering(t, ...replies) {
    const ollama = new Ollama('test-model', 'http://127.0.0.1:1');
    const sent = [];
    ollama.send = async (endpoint, body) => {
        sent.push(body);
        return { message: replies[Math.min(sent.length, replies.length) - 1] };
    };
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});
    return { ollama, sent };
}

const ask = ollama => ollama.sendRequest([{ role: 'user', content: 'hi' }], 'system');

test('the answer outside the reasoning is kept', async t => {
    const { ollama, sent } = ollamaAnswering(t, { content: '<think>\nthinking out loud</think>\nHello there' });
    assert.equal(await ask(ollama), 'Hello there');
    assert.equal(sent.length, 1);
});

test('a plain answer is kept as it is', async t => {
    const { ollama } = ollamaAnswering(t, { content: 'Hello there' });
    assert.equal(await ask(ollama), 'Hello there');
});

test('an answer left inside the reasoning is asked for again', async t => {
    const { ollama, sent } = ollamaAnswering(t,
        { content: '<think>\nHello there, I am inside the trace</think>' },
        { content: '<think>let me answer properly</think>Hello there' });
    assert.equal(await ask(ollama), 'Hello there');
    assert.equal(sent.length, 2);
});

test('a model that keeps answering inside its reasoning is answered from the reasoning at last', async t => {
    const { ollama, sent } = ollamaAnswering(t, { content: '<think>\nHey there! What should we do first?</think>' });
    assert.equal(await ask(ollama), 'Hey there! What should we do first?');
    assert.ok(sent.length >= 2, 'the empty answer is asked for again first');
});

test('reasoning sent apart from the answer is the last fallback', async t => {
    const { ollama } = ollamaAnswering(t, { content: '', thinking: 'I should greet the player.' });
    assert.equal(await ask(ollama), 'I should greet the player.');
});

test('several reasoning blocks are joined', async t => {
    const { ollama } = ollamaAnswering(t, { content: '<think>first</think><think>second</think>' });
    assert.equal(await ask(ollama), 'first\nsecond');
});
