// SPDX-License-Identifier: CC0-1.0
// world.isClearPath asks the pathfinder whether the bot can walk to a mob or an item, and the reflexes act on
// the answer: flee a monster, fight it, pick up an item. The pathfinder thinks in slices (40 ms each by
// default) and reports "partial" after every slice but the last; reading only the first slice took every
// route that needed longer than 40 ms to find for no route at all, though the search was given 100 ms.
import test from 'node:test';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import { isClearPath } from '../src/agent/library/world.js';

const registry = minecraftData('1.21.11');

// A stand-in for mineflayer-pathfinder's search: the same generator shape as bot.pathfinder.getPathFromTo,
// yielding one result per slice, and a getPathTo that, like the real one, returns only the first.
function fakeBot(statuses, { sliceMs = 0, nodesPerSlice } = {}) {
    const calls = { slices: 0, options: null, movements: null };
    const bot = {
        registry,
        entity: { position: { x: 0, y: 64, z: 0 } },
        pathfinder: {
            getPathFromTo: function* (movements, _start, _goal, options) {
                calls.movements = movements;
                calls.options = options;
                for (const status of statuses) {
                    calls.slices++;
                    for (const until = performance.now() + sliceMs; performance.now() < until;);
                    yield { result: { status, path: [], visitedNodes: nodesPerSlice === undefined ? undefined : calls.slices * nodesPerSlice } };
                    if (status !== 'partial') return;
                }
            },
            getPathTo(movements, goal, timeout) {
                return this.getPathFromTo(movements, bot.entity.position, goal, { timeout }).next().value.result;
            },
        },
    };
    return { bot, calls };
}

const zombie = { id: 7, name: 'zombie', position: { x: 0, y: 64, z: -6 } };

test('a way found in a later slice of the search is a clear path', async () => {
    const { bot, calls } = fakeBot(['partial', 'partial', 'success']);
    assert.equal(await isClearPath(bot, zombie), true);
    assert.equal(calls.slices, 3, 'the search went on past its first slice');
    assert.ok(calls.options.timeout <= 1000, 'within its time');
});

test('a search a busy computer has hardly begun goes on past its time; one that has looked far enough ends', async () => {
    // Slices of 40 ms in which a busy computer looks at 20 places: the way is found in the eighth.
    const slow = fakeBot([...Array(7).fill('partial'), 'success'], { sliceMs: 40, nodesPerSlice: 20 });
    assert.equal(await isClearPath(slow.bot, zombie), true, 'not taken for no way after 100 ms');
    // At 1000 places a slice there is no way to be found near: it ends in the slice its 100 ms run out in.
    const fast = fakeBot([...Array(20).fill('partial'), 'success'], { sliceMs: 40, nodesPerSlice: 1000 });
    assert.equal(await isClearPath(fast.bot, zombie), false);
    assert.equal(fast.calls.slices, 3);
});

test('a search that finds no way, or runs out of time, is still no clear path', async () => {
    assert.equal(await isClearPath(fakeBot(['partial', 'noPath']).bot, zombie), false);
    assert.equal(await isClearPath(fakeBot(['partial', 'partial', 'timeout']).bot, zombie), false);
});

test('a clear-path probe cannot bridge or tower with carried blocks', async () => {
    const { bot, calls } = fakeBot(['noPath']);
    bot.inventory = { items: () => [{ type: registry.itemsByName.dirt.id, count: 8 }] };
    assert.equal(await isClearPath(bot, zombie), false);
    assert.equal(calls.movements.countScaffoldingItems(), 0);
    assert.equal(calls.movements.allow1by1towers, false);
});
