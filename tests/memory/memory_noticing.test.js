// Noticing: what a cell the bot saw means for its things, change notes and whose work a block is, on the store
// alone. The recorder's own tests cover the same in a world, from the look-around down.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCells, cubeKey, memoryStorage } from '../../src/agent/memory/cells.js';
import { createChanges } from '../../src/agent/memory/changes.js';
import { kindOf } from '../../src/agent/memory/kinds.js';
import { createNoticing, herdsIn, nearKey } from '../../src/agent/memory/noticing.js';
import { createPlaces } from '../../src/agent/memory/places.js';
import { createThings } from '../../src/agent/memory/things.js';

const SCOPE = 'world:w1/overworld';
const FEET = { x: 0, y: 64, z: 0 };

function store() {
    let t = 1_000_000;
    const now = () => t;
    const memory = {
        cells: createCells({ storage: memoryStorage(), now }),
        things: createThings({ scope: SCOPE, now }),
        places: createPlaces({ scope: SCOPE, now }),
        changes: createChanges({ now }),
    };
    const settle = () => { t += 2000; return memory.changes.settle(); };
    return { ...memory, noticing: createNoticing(memory, kindOf), settle };
}

const newPass = () => ({ appeared: [], built: [], fresh: new Map(), cube: null, feet: FEET });

test('a block the bot dug or placed is its own while it stays that way', () => {
    const { cells, noticing } = store();
    cells.write(0, 64, 0, 'stone');
    cells.tag(0, 64, 0, 'dug');
    assert.equal(noticing.isMine(0, 64, 0, 'air'), true, 'still dug out');
    assert.equal(noticing.isMine(0, 64, 0, 'cobblestone'), false, 'filled in since');
    cells.tag(1, 64, 0, 'placed');
    assert.equal(noticing.isMine(1, 64, 0, 'oak_planks'), true);
    assert.equal(noticing.isMine(1, 64, 0, 'air'), false, 'gone');
    assert.equal(noticing.isMine(2, 64, 0, 'stone'), false, 'no tag');
});

test('a block where the bot had seen air was built by someone: tagged, noted, and kept for the look\'s end', () => {
    const { cells, noticing, settle } = store();
    const pass = newPass();
    for (let x = 0; x < 10; x++) {
        cells.write(x, 64, 3, 'oak_planks');
        noticing.noteDifference(x, 64, 3, 'air', 'oak_planks', null, false, true, pass, false);
    }
    assert.equal(cells.tagOf(0, 64, 3), 'built');
    assert.equal(pass.appeared.length, 30, 'ten cells, as x, y, z');
    assert.equal(pass.built.length, 30);
    const notes = settle();
    assert.equal(notes.length, 1);
    assert.deepEqual(notes[0].added, { oak_planks: 10 });
});

test('a change the bot watched happen is no news, but whose block it is is kept all the same', () => {
    const { cells, noticing, settle } = store();
    for (let x = 0; x < 10; x++) {
        cells.write(x, 64, 3, 'oak_planks');
        noticing.noteDifference(x, 64, 3, 'air', 'oak_planks', null, true, true, null, false);
    }
    assert.deepEqual(settle(), []);
    assert.equal(cells.tagOf(4, 64, 3), 'built');
});

test('a block the bot placed stops being its own once someone puts another there, but not while it places it', () => {
    const { cells, noticing } = store();
    cells.write(0, 64, 0, 'oak_planks');
    cells.tag(0, 64, 0, 'placed');
    noticing.noteDifference(0, 64, 0, 'grass_block', 'oak_planks', null, false, true, null, true);
    assert.equal(cells.tagOf(0, 64, 0), 'placed', 'the bot is placing it now');
    noticing.noteDifference(0, 64, 0, 'oak_planks', 'cobblestone', null, false, true, null, false);
    assert.equal(cells.tagOf(0, 64, 0), 'built', 'someone else\'s block now');
});

test('the second cell of a thing already seen gone is not a second loss', () => {
    const { things, noticing, settle } = store();
    things.see({ x: 0, y: 64, z: 0 }, 'chest', { partner: { x: 1, y: 64, z: 0 } });
    things.see({ x: 1, y: 64, z: 0 }, 'chest', { partner: { x: 0, y: 64, z: 0 } });
    noticing.noteDifference(0, 64, 0, 'chest', 'air', null, false, true, null, false);
    noticing.noteDifference(1, 64, 0, 'chest', 'air', null, false, true, null, false);
    assert.equal(things.get(1, 64, 0)?.provenance, 'gone', 'the chest is remembered gone');
    assert.equal(things.get(0, 64, 0), null, 'and a cell seen holding something else is no part of it');
    assert.deepEqual(settle().map(note => note.gone), [{ chest: 1 }]);
});

test('a crop that was there is kept on the cube being gone over, for its field', () => {
    const { noticing } = store();
    const pass = { ...newPass(), cube: { crops: new Set(), ripe: new Map() } };
    noticing.noteDifference(0, 64, 0, 'wheat', 'air', null, false, true, pass, false);
    assert.deepEqual([...pass.cube.crops], ['wheat']);
});

test('at the end of a look, new blocks of the same kind touching one that appeared are part of it', () => {
    const { cells, noticing, settle } = store();
    const pass = newPass();
    // A wall nine high on ground the bot had seen: only its bottom row stands where it had seen air.
    for (let x = 0; x < 3; x++) {
        for (let y = 64; y < 67; y++) {
            cells.write(x, y, 3, 'cobblestone');
            if (y === 64) noticing.noteDifference(x, y, 3, 'air', 'cobblestone', null, false, true, pass, false);
            else pass.fresh.set(nearKey(FEET, x, y, 3), 'cobblestone');
        }
    }
    pass.fresh.set(nearKey(FEET, 0, 67, 3), 'oak_planks'); // a different block on top is not part of it
    noticing.spreadAppeared(pass);
    assert.equal(cells.tagOf(2, 66, 3), 'built');
    assert.equal(cells.tagOf(0, 67, 3), null);
    const notes = settle();
    assert.deepEqual(notes.map(note => note.added), [{ cobblestone: 9 }]);
});

test('a cube\'s crops become fields from what memory holds of them there', () => {
    const { cells, things, noticing } = store();
    for (let x = 0; x < 4; x++) cells.write(x, 65, 0, 'wheat');
    noticing.noteFields({ cx: 0, cy: 4, cz: 0, crops: new Set(['wheat']), ripe: new Map([['wheat', 3]]) }, { from: 7, day: 2 });
    const [field] = things.fieldsNear({ x: 0, y: 65, z: 0 });
    assert.equal(field.crop, 'wheat');
    assert.equal(field.count, 4, 'every plant memory holds, not only those in view');
    assert.equal(field.ripe, 3);
    assert.equal(field.from, 7);
});

test('animals in view are grouped per cube and kind, at the middle of them, keyed as the recorder keys a cube', () => {
    const herds = herdsIn([
        { name: 'cow', position: { x: 1.5, y: 64, z: 1.5 } },
        { name: 'cow', position: { x: 4.5, y: 64, z: 3.5 } },
        { name: 'sheep', position: { x: 2.5, y: 64, z: 2.5 } },
        { name: 'cow', position: { x: 40.5, y: 64, z: -0.5 } },
    ]);
    assert.deepEqual([...herds.keys()], [cubeKey(0, 4, 0), cubeKey(2, 4, -1)]);
    assert.deepEqual(herds.get(cubeKey(0, 4, 0)), { cx: 0, cy: 4, cz: 0,
        herds: [{ kind: 'cow', count: 2, x: 3, y: 64, z: 2 }, { kind: 'sheep', count: 1, x: 2, y: 64, z: 2 }] });
    assert.deepEqual(herds.get(cubeKey(2, 4, -1)), { cx: 2, cy: 4, cz: -1, herds: [{ kind: 'cow', count: 1, x: 40, y: 64, z: -1 }] });
});
