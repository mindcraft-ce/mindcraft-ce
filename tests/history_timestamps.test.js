import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { History } from '../src/agent/history.js';
import { modesList } from '../src/agent/library/full_state.js';
import { historyPage } from '../src/mindcraft/bot_history.js';

test('history turns keep their time on disk, and the model gets role and content only', async t => {
    const root = process.cwd();
    const dir = mkdtempSync(path.join(tmpdir(), 'ce-history-time-'));
    process.chdir(dir);
    t.after(() => { process.chdir(root); rmSync(dir, { recursive: true, force: true }); });

    const summarized = [];
    const agent = {
        name: 'Andy',
        prompter: { promptMemSaving: async turns => { summarized.push(turns); return 'summary'; } },
        self_prompter: { state: 'stopped', isStopped: () => true },
    };
    const history = new History(agent);
    history.max_messages = 2;
    history.summary_chunk_size = 1;

    const before = Date.now();
    await history.add('Player', 'hello');
    assert.ok(history.turns[0].time >= before);
    assert.deepEqual(history.getHistory(), [{ role: 'user', content: 'Player: hello' }]);
    assert.equal('time' in history.getHistory()[0], false);

    await history.add('Andy', 'hi there');
    await history.compacting;
    // Compaction summarized without times, wrote the full-history file with times, and kept context clean.
    assert.ok(summarized.length > 0);
    assert.ok(summarized.flat().every(turn => !('time' in turn)));
    const files = readdirSync(path.join(dir, 'bots/Andy/histories'));
    assert.equal(files.length, 1);
    assert.match(files[0], /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/, 'history names use an explicit ISO form');
    const full = JSON.parse(readFileSync(path.join(dir, 'bots/Andy/histories', files[0]), 'utf8'));
    assert.ok(full.length > 0);
    assert.ok(full.every(turn => Number.isFinite(turn.time)));

    await history.save();
    const saved = JSON.parse(readFileSync(path.join(dir, 'bots/Andy/memory.json'), 'utf8'));
    assert.ok(saved.turns.every(turn => Number.isFinite(turn.time)));
    assert.deepEqual(history.getHistory().every(turn => !('time' in turn)), true);
});

test('history file dates parse for ISO names and legacy day-first locale names', t => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ce-history-names-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const write = (rel, content) => {
        const file = path.join(dir, rel);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(content));
    };
    const folder = path.join(dir, 'one');
    write('one/histories/17-12-2026_18-11-50.json', [{ role: 'user', content: 'legacy' }]);
    assert.equal(historyPage(folder).turns[0].opens, new Date(2026, 11, 17, 18, 11, 50).getTime());
    rmSync(path.join(folder, 'histories'), { recursive: true, force: true });
    write('one/histories/2026-12-17T18-11-50-123Z.json', [{ role: 'user', content: 'iso' }]);
    assert.equal(historyPage(folder).turns[0].opens, Date.UTC(2026, 11, 17, 18, 11, 50, 123));
});

test('mode list exposes names, descriptions and state without touching modes.js', () => {
    const modes = {
        getDocs: () => 'Agent Modes:\n- self_preservation(ON): Keep alive\n- hunting(OFF): Hunt mobs',
        getJson: () => ({ self_preservation: true, hunting: false }),
    };
    assert.deepEqual(modesList(modes), [
        { name: 'self_preservation', description: 'Keep alive', on: true },
        { name: 'hunting', description: 'Hunt mobs', on: false },
    ]);
});
