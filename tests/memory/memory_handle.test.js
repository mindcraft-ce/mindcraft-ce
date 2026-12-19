// The handle's questions: answered from the store open now, and as if nothing were remembered with none open.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RECORDER, STORE, memoryQuestions } from '../../src/agent/memory/handle.js';
import { createCells, memoryStorage } from '../../src/agent/memory/cells.js';
import { createThings } from '../../src/agent/memory/things.js';

const asked = handle => Object.defineProperties(handle, Object.getOwnPropertyDescriptors(memoryQuestions(handle)));

test('with no world open, every question answers as if nothing were remembered', () => {
    const handle = asked({ [STORE]: null, [RECORDER]: null });
    assert.equal(handle.isOpen, false);
    assert.equal(handle.dir, null);
    assert.equal(handle.blockAt(0, 0, 0), null);
    assert.equal(handle.seenOpen(0, 0, 0, 3), false);
    assert.equal(handle.tagOf(0, 0, 0), null);
    assert.deepEqual(handle.nearestBlocks(['stone'], { x: 0, y: 0, z: 0 }), []);
    assert.equal(handle.lookedAt(0, 0, 0), 0);
    assert.equal(handle.hasCells(0, 0, 0), false);
    const visited = [];
    handle.eachCell(0, 0, 0, (...cell) => visited.push(cell));
    assert.deepEqual(visited, []);
    assert.equal(handle.contentsAt(0, 0, 0), null);
    assert.deepEqual(handle.thingsWithin({ x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 }), []);
    assert.deepEqual(handle.findItem('iron', { x: 0, y: 0, z: 0 }), []);
    assert.deepEqual(handle.fieldsNear({ x: 0, y: 0, z: 0 }), []);
    assert.equal(handle.viewTakenIn, true, 'nothing to wait for');
});

test('the questions follow the store the handle holds when asked, as a new dimension swaps it', () => {
    const handle = asked({ [STORE]: null, [RECORDER]: null });
    const now = () => 1000;
    const open = name => {
        const cells = createCells({ storage: memoryStorage(), now });
        cells.write(1, 2, 3, name);
        cells.tag(1, 2, 3, 'built');
        const things = createThings({ scope: name, now });
        things.see({ x: 5, y: 2, z: 5 }, 'chest', {});
        things.setContents({ x: 5, y: 2, z: 5 }, [{ name: 'iron_ingot', count: 3 }], { freeSlots: 20 });
        return { dir: `/memory/${name}`, cells, things };
    };
    handle[STORE] = open('stone');
    handle[RECORDER] = { viewTakenIn: false };
    assert.equal(handle.isOpen, true);
    assert.equal(handle.dir, '/memory/stone');
    assert.equal(handle.blockAt(1, 2, 3), 'stone');
    assert.equal(handle.tagOf(1, 2, 3), 'built');
    assert.equal(handle.hasCells(0, 0, 0), true);
    assert.deepEqual(handle.nearestBlocks(['stone'], { x: 0, y: 2, z: 0 }).map(hit => hit.name), ['stone']);
    assert.deepEqual(handle.thingsWithin({ x: 4, y: 1, z: 4 }, { x: 6, y: 3, z: 6 }).map(thing => thing.name), ['chest']);
    assert.deepEqual(handle.contentsAt(5, 2, 5).items, { iron_ingot: 3 });
    assert.deepEqual(handle.findItem('iron', { x: 0, y: 2, z: 0 }).map(hit => hit.items), [{ iron_ingot: 3 }]);
    assert.equal(handle.viewTakenIn, false);

    handle[STORE] = open('netherrack');
    assert.equal(handle.blockAt(1, 2, 3), 'netherrack');
});
