// The store: its layers opened and saved together, and how long that takes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openMemory } from '../../src/agent/memory/store.js';
import { scopeDir } from '../../src/agent/scope/files.js';

const SCOPE = 'world:w1/overworld';

/** A clock that moves on `step` milliseconds each time it is read. */
const steppingClock = step => {
    let t = 0;
    return () => (t += step);
};

/** Opens memory in a fresh folder, with its warnings kept in a list. */
function open({ step, slowMs = 20, baseDir = mkdtempSync(path.join(tmpdir(), 'store-')), scope = SCOPE } = {}) {
    const warnings = [];
    const memory = openMemory({
        baseDir, scope,
        clock: steppingClock(step), slowMs, warn: message => warnings.push(message),
    });
    return { memory, warnings };
}

const walk = (memory, x) => memory.trail.visit({ x, y: 64, z: 0 }, { kind: 'walk', supported: true });

test('each layer saved is timed, building the text apart from writing it, with its size', () => {
    const { memory } = open({ step: 1 });
    walk(memory, 0);
    memory.save();
    const { trail } = memory.timings.saved;
    assert.equal(trail.buildMs, 1);
    assert.equal(trail.writeMs, 1);
    assert.ok(trail.bytes > 0);
    assert.equal(memory.timings.saved.things, undefined, 'a layer with nothing new is not written, nor timed');
    for (const layer of ['places', 'changes', 'cells', 'things', 'trail']) assert.equal(typeof memory.timings.opened[layer], 'number', layer);
});

test('a slow save warns once for that layer, and a quick one never', () => {
    const slow = open({ step: 15 });
    walk(slow.memory, 0);
    slow.memory.save();
    assert.equal(slow.warnings.length, 1);
    assert.match(slow.warnings[0], /^\[world memory\] Saving the trail took 30 ms \(15 to build the text, 15 to write \d+ bytes\)/);
    walk(slow.memory, 10);
    slow.memory.save();
    assert.equal(slow.warnings.length, 1, 'once per layer');

    const quick = open({ step: 5 });
    walk(quick.memory, 0);
    quick.memory.save();
    assert.deepEqual(quick.warnings, []);
});

test('opening a world warns when a layer is slow to load', () => {
    const { warnings } = open({ step: 150 });
    assert.equal(warnings.length, 5, 'each layer took 150 ms');
    assert.match(warnings[0], /^\[world memory\] Opening the places took 150 ms/);
});

test('a world opened again, as after a trip through a portal and back, does not repeat what was told', () => {
    const baseDir = mkdtempSync(path.join(tmpdir(), 'store-'));
    const first = open({ step: 150, baseDir });
    walk(first.memory, 0);
    first.memory.save();
    assert.equal(first.warnings.length, 6, 'five slow openings and a slow save');
    assert.equal(open({ step: 150, baseDir, scope: 'world:w1/the_nether' }).warnings.length, 5, 'another dimension is told of on its own');
    const again = open({ step: 150, baseDir });
    walk(again.memory, 0);
    again.memory.save();
    assert.deepEqual(again.warnings, []);
});

test('a file with valid JSON but the wrong shape is set aside and the world still opens', () => {
    const baseDir = mkdtempSync(path.join(tmpdir(), 'store-wrong-shape-'));
    const dir = scopeDir(baseDir, SCOPE);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'changes.json'), '{"notes":5}');
    writeFileSync(path.join(dir, 'places.json'), JSON.stringify({ version: 1, scope: SCOPE, places: 5 }));
    writeFileSync(path.join(dir, 'things.json'), JSON.stringify({ version: 1, scope: SCOPE, things: 5 }));
    writeFileSync(path.join(dir, 'trail.json'), JSON.stringify({ version: 1, scope: SCOPE, crumbs: 5 }));
    const memory = openMemory({ baseDir, scope: SCOPE, warn: () => {} });
    assert.equal(memory.changes.recent().length, 0);
    assert.equal(memory.places.size, 0);
    assert.equal(memory.things.size, 0);
    assert.equal(memory.trail.size, 0);
    assert.equal(readdirSync(dir).filter(name => name.includes('.damaged-')).length, 4);
});
