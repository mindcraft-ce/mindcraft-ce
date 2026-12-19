// Memory compaction runs in the background: add() returns once the turn is stored, and turns leave the
// context only when a real summary of them is in memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { History } from '../src/agent/history.js';
import { setSettings } from '../src/agent/settings.js';

function tempDir(t) {
    const root = process.cwd();
    const dir = mkdtempSync(path.join(tmpdir(), 'ce-history-background-'));
    process.chdir(dir);
    t.after(() => { process.chdir(root); setSettings({}); rmSync(dir, { recursive: true, force: true }); });
}

function makeHistory(promptMemSaving) {
    setSettings({ max_messages: 2, max_memory_chars: 4000 });
    const history = new History({
        name: 'Andy',
        prompter: { promptMemSaving },
        self_prompter: { state: 'stopped', isStopped: () => true },
    });
    history.max_messages = 2;
    history.summary_chunk_size = 1;
    return history;
}

// Whether add's result (a value or a promise) settles within 50 ms.
const settles = result => Promise.race([
    Promise.resolve(result).then(() => true),
    new Promise(resolve => setTimeout(() => resolve(false), 50)),
]);

function storedTurns() {
    const dir = './bots/Andy/histories';
    return existsSync(dir) ? readdirSync(dir).length : 0;
}

test('add returns while the summary is still being written, and the turns stay in context meanwhile', async t => {
    tempDir(t);
    t.mock.method(console, 'log', () => {});
    const summary = Promise.withResolvers();
    const history = makeHistory(() => summary.promise);

    await history.add('Player', 'one');
    assert.equal(await settles(history.add('Andy', 'two')), true, 'add does not wait on the summary');
    assert.deepEqual(history.getHistory().map(turn => turn.content), ['Player: one', 'two']);

    summary.resolve('memory one');
    await history.compacting;
    assert.equal(history.memory, 'memory one');
    // The assistant turn right after the chunk goes with it, so the context starts with a user turn.
    assert.deepEqual(history.getHistory(), []);
});

test('an empty summary keeps the turns in context and the old memory', async t => {
    tempDir(t);
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'error', () => {});
    for (const empty of ['', '   \n\t ', null]) {
        const history = makeHistory(() => Promise.resolve(empty));
        history.memory = 'what I knew before';
        await history.add('Player', 'hello');
        await history.add('Andy', 'hi');
        await history.compacting;
        assert.equal(history.memory, 'what I knew before');
        assert.deepEqual(history.getHistory().map(turn => turn.content), ['Player: hello', 'hi'], String(empty));
        assert.equal(storedTurns(), 0, 'nothing reaches the full history without a summary');
    }
});

test('a summarizer that keeps failing neither blocks add nor retries in a loop', async t => {
    tempDir(t);
    t.mock.method(console, 'log', () => {});
    const errors = t.mock.method(console, 'error', () => {});
    let attempts = 0;
    const history = makeHistory(() => { attempts++; return Promise.reject(new Error('rate limited')); });

    await history.add('Player', 'one');
    assert.equal(await settles(history.add('Andy', 'two')), true);
    await history.compacting;
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(attempts, 1, 'one failed attempt, not a retry loop');
    assert.ok(errors.mock.calls.some(call => String(call.arguments[0]).includes('Error compacting history')));

    // The next turn tries again, once.
    assert.equal(await settles(history.add('Player', 'three')), true);
    await history.compacting;
    assert.equal(attempts, 2);
    assert.deepEqual(history.getHistory().map(turn => turn.content), ['Player: one', 'two', 'Player: three']);
});

test('turns added during a summary are compacted after it, one summary at a time', async t => {
    tempDir(t);
    t.mock.method(console, 'log', () => {});
    const gates = [];
    let active = 0, maxActive = 0;
    const history = makeHistory(turns => {
        active++;
        maxActive = Math.max(maxActive, active);
        const gate = Promise.withResolvers();
        gates.push({ gate, turns: turns.map(turn => turn.content) });
        return gate.promise.finally(() => { active--; });
    });

    await history.add('Player', 'one');
    await history.add('Andy', 'two');
    await history.add('Player', 'three');
    await history.add('Andy', 'four');
    assert.equal(gates.length, 1, 'only one summary at a time');
    gates[0].gate.resolve('memory one');
    for (let i = 0; i < 20 && gates.length < 2; i++) await Promise.resolve();
    assert.equal(gates.length, 2, 'the running compaction takes the turns added meanwhile');
    assert.deepEqual(gates.map(({ turns }) => turns), [['Player: one', 'two'], ['Player: three', 'four']]);
    gates[1].gate.resolve('memory two');
    await history.compacting;
    assert.equal(maxActive, 1);
    assert.equal(history.memory, 'memory two');
    assert.deepEqual(history.getHistory(), []);
});

test('a compaction that finishes after the turn was saved saves again: memory.json holds the summary, not the old turns', async t => {
    tempDir(t);
    t.mock.method(console, 'log', () => {});
    const summary = Promise.withResolvers();
    const history = makeHistory(() => summary.promise);
    await history.add('Player', 'one');
    await history.add('Andy', 'two');
    // As Agent.storeMessage does: the turn is saved at once, before the summary is written.
    await history.save();
    summary.resolve('memory one');
    await history.compacting;
    const saved = JSON.parse(readFileSync(history.memory_fp, 'utf8'));
    assert.equal(saved.memory, 'memory one');
    assert.deepEqual(saved.turns, [], 'the summarized turns are in the full history now, not in memory.json');
});

test('a compaction that found its turns replaced meanwhile writes nothing', async t => {
    tempDir(t);
    t.mock.method(console, 'log', () => {});
    const summary = Promise.withResolvers();
    const history = makeHistory(() => summary.promise);
    await history.add('Player', 'one');
    await history.add('Andy', 'two');
    const saves = t.mock.method(history, 'save', () => Promise.resolve());
    history.turns = [];
    summary.resolve('memory one');
    await history.compacting;
    assert.equal(saves.mock.callCount(), 0);
});
