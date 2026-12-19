// exclusionAreasBreak prices the blocks a path breaks: what a function in it returns for a block is added to the
// cost of every move that breaks that block, and 100 or more keeps the block from being broken at all. A price
// lets a search weigh a dig against a way round; were it only a veto, a caller could not make a dig dearer
// without forbidding it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

function neighbors(bot, node, weight) {
    const movements = new pf.Movements(bot);
    if (weight !== undefined) movements.exclusionAreasBreak.push(block => block.name === 'stone' || block.name === 'torch' ? weight : 0);
    return movements.getNeighbors({ ...node, hash: `${node.x},${node.y},${node.z}` });
}
const at = (moves, x, y, z) => moves.find(move => move.x === x && move.y === y && move.z === z);

test('a step through a wall costs the price of each block it breaks', t => {
    // A wall of stone, two blocks high, at x = 1.
    const wall = (x, y) => y <= 69 ? 'dirt' : x === 1 && y <= 71 ? 'stone' : 'air';
    const bot = pathfinderBot({ blocks: wall, position: new Vec3(0.5, 70, 0.5) });
    t.after(() => bot.end());
    const node = { x: 0, y: 70, z: 0, remainingBlocks: 0 };
    const free = at(neighbors(bot, node), 1, 70, 0);
    const priced = at(neighbors(bot, node, 20), 1, 70, 0);
    assert.equal(priced.toBreak.length, 2);
    assert.equal(priced.cost, free.cost + 2 * 20);
    assert.equal(at(neighbors(bot, node, 100), 1, 70, 0), undefined, 'and 100 forbids it');
});

test('a pillar up from a cell with a torch in it costs the price of the torch', t => {
    const torch = (x, y, z) => y <= 69 ? 'stone' : x === 0 && y === 70 && z === 0 ? 'torch' : 'air';
    const bot = pathfinderBot({ blocks: torch, position: new Vec3(0.5, 70, 0.5), items: [{ name: 'dirt', count: 8 }] });
    t.after(() => bot.end());
    const node = { x: 0, y: 70, z: 0, remainingBlocks: 8 };
    const free = at(neighbors(bot, node), 0, 71, 0);
    const priced = at(neighbors(bot, node, 20), 0, 71, 0);
    assert.deepEqual(priced.toBreak.map(String), ['(0, 70, 0)']);
    assert.equal(priced.cost, free.cost + 20);
});
