// A conversation longer than the model takes is asked about with its older half left out, for the one request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Prompter } from '../src/models/prompter.js';
import { FRESH_HEADING } from '../src/models/prompt_layout.js';
import { setSettings } from '../src/agent/settings.js';

const root = process.cwd();
const temporary = mkdtempSync(path.join(tmpdir(), 'mindcraft-too-long-'));
test.before(() => process.chdir(temporary));
test.after(() => { process.chdir(root); rmSync(temporary, { recursive: true, force: true }); });
test.beforeEach(t => { t.mock.method(console, 'warn', () => {}); });

const STATS = { type: 'function', function: { name: 'stats', description: 'Stats', parameters: { type: 'object', properties: {} } } };
const refused = (message, more = {}) => Object.assign(new Error(message), { status: 400, ...more });
const answer = { choices: [{ finish_reason: 'stop', message: { content: 'done' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } };

/** Asks a model that takes at most `most` turns, each longer request being refused with `error`. Answers what was sent. */
async function ask(history, { most, error }) {
    setSettings({ base_profile: 'assistant', num_examples: 0 });
    const agent = { name: 'TestBot', blocked_actions: [], history: { memory: '' }, bot: { entity: { position: { x: 0, y: 64, z: 0 } }, inventory: {} } };
    const prompter = new Prompter(agent, { name: 'TestBot', model: 'ollama/test', cooldown: 0 });
    prompter.replaceStrings = text => Promise.resolve(text);
    const sent = [];
    const model = { model_name: 'test', openai: { chat: { completions: { create: pack => {
        const turns = pack.messages.slice(1, -1); // without the system prompt and the fresh block
        assert.ok(pack.messages.at(-1).content.startsWith(FRESH_HEADING), 'the live state is always sent');
        sent.push(turns);
        return turns.length > most ? Promise.reject(error) : Promise.resolve(answer);
    } } } } };
    const before = structuredClone(history);
    try {
        await prompter.requestTools(history, 'System.', [STATS], null, model, 'task');
    } catch (failure) {
        return { sent, failure };
    }
    assert.deepEqual(history, before, 'the asker keeps all of it');
    return { sent };
}

/** `count` tool calls of the model, each with its result. */
const steps = (count, from = 0) => Array.from({ length: count }, (_, i) => `c${from + i}`).flatMap(id => [
    { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'stats', arguments: '{}' } }] },
    { role: 'tool', name: 'stats', tool_call_id: id, content: `result of ${id}` },
]);
const said = content => ({ role: 'user', content });

/** That each tool result in a request comes with its call, and each call with its result: a provider refuses it otherwise. */
function assertWhole(turns) {
    assert.deepEqual(turns.filter(turn => turn.role === 'tool').map(turn => turn.tool_call_id), turns.flatMap(turn => turn.tool_calls ?? []).map(call => call.id));
}

test('a job\'s conversation too long for the model is asked about with its older half left out', async () => {
    for (const error of [refused('This model\'s maximum context length is 8192 tokens'), refused('prompt is too long: 210000 tokens > 200000 maximum'),
        refused('too long', { code: 'context_length_exceeded' }), refused('The input token count (90000) exceeds the maximum number of tokens allowed (32000).')]) {
        const { sent, failure } = await ask([said('Collect logs'), ...steps(10)], { most: 12, error });
        assert.equal(failure, undefined);
        assert.deepEqual(sent.map(turns => turns.length), [21, 11]);
        assert.deepEqual([sent[1][0].content, sent[1].at(-1).content], ['Collect logs', 'result of c9'], 'what was asked, and the latest');
        assertWhole(sent[1]);
    }
});

test('it is made shorter until it fits', async () => {
    const { sent, failure } = await ask([said('Collect logs'), ...steps(20)], { most: 6, error: refused('maximum context length') });
    assert.equal(failure, undefined);
    assert.ok(sent.length > 2 && sent.at(-1).length <= 6);
    sent.forEach(assertWhole);
});

test('a conversation over several jobs keeps what the work left in it was asked with', async () => {
    const history = [said('Collect logs'), ...steps(3), said('Now build a hut'), ...steps(6, 3), said('Hurry')];
    const { sent } = await ask(history, { most: 12, error: refused('maximum context length') });
    const [first, ...rest] = sent[1];
    assert.equal(first.content, 'Now build a hut');
    assert.equal(rest.at(-1).content, 'Hurry');
    assert.ok(rest.length > 5);
    assertWhole(sent[1]);
});

test('one that can\'t be made shorter fails, and a rate limit that speaks of tokens is not taken for length', async () => {
    const short = await ask([said('hi')], { most: 0, error: refused('maximum context length') });
    assert.match(short.failure.message, /maximum context/);
    assert.equal(short.sent.length, 1);
    const busy = await ask([said('hi'), ...steps(5)], { most: 0, error: refused('Request too large: maximum number of tokens per minute', { status: 429 }) });
    assert.equal(busy.failure.status, 429);
    assert.equal(busy.sent.length, 1);
});
