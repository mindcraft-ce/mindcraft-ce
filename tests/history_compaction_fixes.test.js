// History compaction is serialized, runs in the background, catches summary failures instead of leaking
// rejections, and saves saved places.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { History } from '../src/agent/history.js';
import { MemoryBank } from '../src/agent/memory_bank.js';
import { setSettings } from '../src/agent/settings.js';

function tempDir(t, prefix) {
    const root = process.cwd();
    const dir = mkdtempSync(path.join(tmpdir(), prefix));
    process.chdir(dir);
    t.after(() => { process.chdir(root); setSettings({}); rmSync(dir, { recursive: true, force: true }); });
    return dir;
}

test('overlapping adds compact one at a time in order without losing turns or memory', async t => {
    tempDir(t, 'ce-history-serial-');
    t.mock.method(console, 'log', () => {});
    setSettings({ max_messages: 2, max_memory_chars: 4000 });
    const gates = [];
    const summarized = [];
    let active = 0, maxActive = 0;
    const agent = {
        name: 'Andy',
        prompter: {
            promptMemSaving: turns => {
                active++;
                maxActive = Math.max(maxActive, active);
                summarized.push(turns.map(turn => turn.content));
                const gate = Promise.withResolvers();
                gates.push(gate);
                return gate.promise.finally(() => { active--; });
            },
        },
        self_prompter: { state: 'stopped', isStopped: () => true },
    };
    const history = new History(agent);
    history.max_messages = 2;
    history.summary_chunk_size = 1;

    await history.add('Player', 'one');
    await history.add('Andy', 'two');
    assert.equal(gates.length, 1, 'the first compaction starts at once');
    // Add two more turns while the first summary is still pending; this queues a second compaction.
    await history.add('Player', 'three');
    await history.add('Andy', 'four');
    assert.equal(gates.length, 1, 'the second compaction waits for the first');

    gates[0].resolve('memory one');
    // Wait for the second compaction to start.
    for (let i = 0; i < 20 && gates.length < 2; i++) await Promise.resolve();
    assert.equal(gates.length, 2);
    assert.equal(maxActive, 1, 'only one summary ran at a time');
    gates[1].resolve('memory two');
    await history.compacting;
    assert.equal(history.memory, 'memory two');
    await history.add('Player', 'five');
    await history.add('Andy', 'six');
    for (let i = 0; i < 20 && gates.length < 3; i++) await Promise.resolve();
    assert.equal(gates.length, 3);
    gates[2].resolve('memory three');
    await history.compacting;
    assert.equal(maxActive, 1);
    assert.deepEqual(summarized.slice(0, 3), [
        ['Player: one', 'two'],
        ['Player: three', 'four'],
        ['Player: five', 'six'],
    ]);
    assert.equal(history.memory, 'memory three');
    const files = readdirSync('./bots/Andy/histories');
    const stored = files.map(file => JSON.parse(readFileSync(`./bots/Andy/histories/${file}`, 'utf8'))).flat();
    assert.deepEqual(stored.slice(0, 4).map(turn => turn.content), ['Player: one', 'two', 'Player: three', 'four']);
});

test('a rejected summary does not reject add, logs once, and keeps the turns for the next try', async t => {
    tempDir(t, 'ce-history-reject-');
    t.mock.method(console, 'log', () => {});
    const errors = t.mock.method(console, 'error', () => {});
    setSettings({ max_messages: 2, max_memory_chars: 4000 });
    let attempts = 0;
    const agent = {
        name: 'Andy',
        prompter: {
            promptMemSaving: async () => {
                attempts++;
                if (attempts === 1) throw new Error('summary service down');
                return 'recovered memory';
            },
        },
        self_prompter: { state: 'stopped', isStopped: () => true },
    };
    const history = new History(agent);
    history.max_messages = 2;
    history.summary_chunk_size = 1;
    history.memory = 'old memory';

    await history.add('Player', 'one');
    assert.doesNotThrow(() => history.add('Andy', 'two'));
    await history.compacting;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(history.memory, 'old memory');
    assert.ok(errors.mock.calls.some(call => String(call.arguments[0]).includes('Error compacting history')));
    assert.deepEqual(history.turns.map(turn => turn.content), ['Player: one', 'two'], 'turns are not lost on failure');
    await history.save();
    const saved = JSON.parse(readFileSync(history.memory_fp, 'utf8'));
    assert.deepEqual(saved.turns.map(turn => turn.content), ['Player: one', 'two']);

    await history.add('Player', 'three');
    await history.compacting;
    assert.equal(history.memory, 'recovered memory', 'the next compaction retries successfully');
});

test('saved places and last death position persist across a History restart', async t => {
    tempDir(t, 'ce-history-places-');
    t.mock.method(console, 'log', () => {});
    setSettings({ max_messages: 15, max_memory_chars: 4000 });
    const makeAgent = name => {
        const agent = {
            name,
            memory_bank: new MemoryBank(),
            prompter: { promptMemSaving: async () => 'summary' },
            self_prompter: { state: 'stopped', isStopped: () => true },
        };
        agent.history = new History(agent);
        return agent;
    };
    const first = makeAgent('Andy');
    first.memory_bank.rememberPlace('home', 10, 64, -20);
    first.memory_bank.rememberPlace('last_death_position', 1, 60, 2);
    await first.history.save();
    const file = JSON.parse(readFileSync(first.history.memory_fp, 'utf8'));
    assert.deepEqual(file.saved_places, {
        home: [10, 64, -20],
        last_death_position: [1, 60, 2],
    });

    const second = makeAgent('Andy');
    second.history.load();
    assert.deepEqual(second.memory_bank.recallPlace('home'), [10, 64, -20]);
    assert.deepEqual(second.memory_bank.recallPlace('last_death_position'), [1, 60, 2]);
});
