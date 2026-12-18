// SPDX-License-Identifier: CC0-1.0
// A load or an end moves bot folders aside instead of deleting them (bots/<agent>.replaced-<time>,
// bots/<agent>.removed-<time>). Only the newest few of each are kept: loading the same session again and again
// doesn't leave a full copy of every bot folder each time.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readdirSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as sessions from '../src/mindcraft/sessions.js';

const root = mkdtempSync(path.join(tmpdir(), 'ce-set-aside-'));
const bots = path.join(root, 'bots');
sessions.setDirs({ bots, sessions: path.join(root, 'sessions') });
after(() => rmSync(root, { recursive: true, force: true }));

const realNow = Date.now;
let clock = 1_000_000;
const working = (name, text) => {
    mkdirSync(path.join(bots, name), { recursive: true });
    writeFileSync(path.join(bots, name, 'memory.json'), text);
};
function setAside(name, label, text) {
    working(name, text);
    Date.now = () => ++clock;
    try { return sessions.setAsideAgents([name], label); } finally { Date.now = realNow; }
}
const aside = (name, label) => readdirSync(bots).filter(f => f.startsWith(`${name}.${label}-`)).sort();

test('only the newest set-aside folders of an agent are kept, for each kind', () => {
    for (let i = 1; i <= 6; i++) setAside('andy', 'replaced', `load ${i}`);
    setAside('andy', 'removed', 'removed once');
    setAside('jill', 'replaced', 'jill once');
    const kept = aside('andy', 'replaced');
    assert.equal(kept.length, sessions.KEEP_SET_ASIDE);
    const texts = kept.map(f => readFileSync(path.join(bots, f, 'memory.json'), 'utf8'));
    assert.deepEqual(texts, ['load 4', 'load 5', 'load 6']);
    assert.equal(aside('andy', 'removed').length, 1, 'a removed folder is not counted with the replaced ones');
    assert.equal(aside('jill', 'replaced').length, 1, 'another agent\'s are its own');
});

test('what is set aside is reported, whether or not older ones were deleted', () => {
    const moved = setAside('kim', 'replaced', 'kim');
    assert.equal(moved.length, 1);
    assert.equal(moved[0].name, 'kim');
    assert.equal(readFileSync(path.join(moved[0].aside, 'memory.json'), 'utf8'), 'kim');
});
