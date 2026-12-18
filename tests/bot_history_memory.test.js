// Counting a bot's turns, which the History page does for every bot on each request, keeps only the counts:
// the parsed turns of every history file are not held in memory, only those of the few files a page shows.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { historyLength, historyPage, cachedTurnCount } from '../src/mindcraft/bot_history.js';

const root = mkdtempSync(path.join(tmpdir(), 'ce-bot-history-memory-'));
after(() => rmSync(root, { recursive: true, force: true }));

function bot(name, files, per_file) {
    const folder = path.join(root, name);
    mkdirSync(path.join(folder, 'histories'), { recursive: true });
    let n = 0;
    for (let f = 0; f < files; f++) {
        const turns = Array.from({ length: per_file }, () => ({ role: 'user', content: `turn ${n++}` }));
        // ISO names, in the order they were written
        writeFileSync(path.join(folder, 'histories', `2026-01-01T00-00-${String(f).padStart(2, '0')}Z.json`), JSON.stringify(turns));
    }
    writeFileSync(path.join(folder, 'memory.json'), JSON.stringify({ memory: '', turns: [{ role: 'user', content: `turn ${n}` }] }));
    return folder;
}

test('counting every bot\'s turns holds no turns, and a page holds only its own files\' turns', () => {
    const folders = ['a', 'b', 'c'].map(name => bot(name, 30, 50));
    for (const folder of folders) assert.equal(historyLength(folder), 30 * 50 + 1);
    assert.equal(cachedTurnCount(), 0);

    const page = historyPage(folders[0], { limit: 20 });
    assert.deepEqual(page.turns.map(turn => turn.content), Array.from({ length: 20 }, (_, i) => `turn ${1481 + i}`));
    assert.equal(page.total, 1501);
    assert.ok(cachedTurnCount() <= 50 + 1, `held ${cachedTurnCount()} turns for a page of 20`);

    // a page across files is read whole and in order
    const across = historyPage(folders[1], { before: 105, limit: 10 });
    assert.deepEqual(across.turns.map(turn => turn.n), [95, 96, 97, 98, 99, 100, 101, 102, 103, 104]);
    assert.deepEqual(across.turns.map(turn => turn.content), across.turns.map(turn => `turn ${turn.n}`));
    assert.equal(across.turns[5].opens, Date.UTC(2026, 0, 1, 0, 0, 2));
});
