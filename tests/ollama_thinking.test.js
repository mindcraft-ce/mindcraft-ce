// A thinking model's answer is what it leaves outside its reasoning. An empty answer is asked for once
// more, and if it is empty again the request fails plainly: the reasoning is never the answer, as it can
// name commands the model weighed and turned down.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ollama } from '../src/models/ollama.js';
import { withoutThinking } from '../src/models/thinking.js';
import { containsCommand } from '../src/agent/commands/index.js';

const NO_ANSWER = 'I thought too hard, sorry, try again.';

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

// What the prompter makes of the reply.
const ask = async ollama => withoutThinking(await ollama.sendRequest([{ role: 'user', content: 'hi' }], 'system'));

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

test('an answer that stays empty is asked for once more, then fails without the reasoning', async t => {
    const { ollama, sent } = ollamaAnswering(t,
        { content: '<think>\nI could !attack("zombie"), but no, better to just say hi.</think>' });
    const answer = await ask(ollama);
    assert.equal(sent.length, 2);
    assert.equal(answer, NO_ANSWER);
    assert.ok(!answer.includes('attack'));
    assert.equal(containsCommand(answer), null);
});

test('reasoning sent apart from an empty answer is not the answer', async t => {
    const { ollama, sent } = ollamaAnswering(t,
        { content: '', thinking: 'Maybe !goToPlayer("steve", 3)? No, I will wait.' });
    const answer = await ask(ollama);
    assert.equal(sent.length, 2);
    assert.equal(answer, NO_ANSWER);
    assert.equal(containsCommand(answer), null);
});

test('reasoning beside a real answer stays out of it', async t => {
    const { ollama } = ollamaAnswering(t,
        { content: '<think>!attack("zombie")? no.</think>Hello there', thinking: '!discard("dirt", 1)' });
    assert.equal(await ask(ollama), 'Hello there');
});

test('a closing tag after prefilled reasoning does not expose commands', async t => {
    const { ollama, sent } = ollamaAnswering(t, {content: 'I considered !stop but ruled it out.</think>Hello there'});
    const answer = await ask(ollama);
    assert.equal(answer, 'Hello there');
    assert.equal(containsCommand(answer), null);
    assert.equal(sent.length, 1);
});

test('an unfinished reasoning block after a complete block cannot become a command', async t => {
    const { ollama } = ollamaAnswering(t, {content: '<think>First thought.</think><think>I considered !stop'});
    const answer = await ask(ollama);
    assert.equal(answer, NO_ANSWER);
    assert.equal(containsCommand(answer), null);
});
