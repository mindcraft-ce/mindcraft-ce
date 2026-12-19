// A shut door or fence gate is opened by a click, and the one move that clicks it is the step straight into it
// (getMoveForward). No other move opens it, so no other move goes through it: a diagonal into a shut gate,
// planned with no click, walks the bot into the gate until it is stuck.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

const require = createRequire(import.meta.url);

// A stone floor at y 69, open above, with blocks put in at the given positions and states.
function withBlocks(blocks, placed) {
    const bot = pathfinderBot({ blocks, position: new Vec3(0.5, 70, 0.5) });
    const Block = require('prismarine-block')(bot.registry);
    for (const [pos, name, properties] of placed) bot.world.setBlockStateId(pos, Block.fromProperties(name, properties, 0).stateId);
    return bot;
}
const flat = (x, y) => y <= 69 ? 'stone' : 'air';
const gate = { facing: 'east', in_wall: false, open: false, powered: false };
const neighbors = (bot, x, y, z) => new pf.Movements(bot).getNeighbors({ x, y, z, remainingBlocks: 0, hash: `${x},${y},${z}` });
const at = (moves, x, y, z) => moves.filter(move => move.x === x && move.y === y && move.z === z);
const clicks = move => move.toPlace.filter(place => place.useOne).map(place => `${place.x},${place.y},${place.z}`);

test('no diagonal into a shut fence gate', t => {
    const bot = withBlocks(flat, [[new Vec3(1, 70, 1), 'oak_fence_gate', gate]]);
    t.after(() => bot.end());
    assert.deepEqual(at(neighbors(bot, 0, 70, 0), 1, 70, 1), []);
    // straight on, it is clicked open
    const [straight] = at(neighbors(bot, 0, 70, 1), 1, 70, 1);
    assert.deepEqual(clicks(straight), ['1,70,1']);
});

test('no diagonal under a shut fence gate at head height', t => {
    const bot = withBlocks(flat, [[new Vec3(1, 71, 1), 'oak_fence_gate', gate]]);
    t.after(() => bot.end());
    for (const move of at(neighbors(bot, 0, 70, 0), 1, 70, 1)) {
        assert.ok(move.toBreak.length > 0 || clicks(move).length > 0, 'a diagonal into the gate with neither a dig nor a click');
    }
});

test('no step down into a shut fence gate', t => {
    // The bot on a step at x = 0, the gate on the floor below the step.
    const step = (x, y) => y <= 69 || (x === 0 && y === 70) ? 'stone' : 'air';
    const bot = withBlocks(step, [[new Vec3(1, 70, 0), 'oak_fence_gate', gate]]);
    t.after(() => bot.end());
    assert.deepEqual(at(neighbors(bot, 0, 71, 0), 1, 70, 0), []);
});

test('a shut door is clicked open straight on, both halves of it', t => {
    const half = h => ({ facing: 'west', half: h, hinge: 'left', open: false, powered: false });
    const bot = withBlocks(flat, [[new Vec3(1, 70, 0), 'oak_door', half('lower')], [new Vec3(1, 71, 0), 'oak_door', half('upper')]]);
    t.after(() => bot.end());
    const [straight] = at(neighbors(bot, 0, 70, 0), 1, 70, 0);
    assert.ok(straight, 'a step through the doorway');
    assert.deepEqual(clicks(straight), ['1,70,0']);
    assert.deepEqual(straight.toBreak, [], 'the upper half is opened with the lower, not dug');
    assert.deepEqual(at(neighbors(bot, 0, 70, 1), 1, 70, 0), [], 'and no diagonal into it');
});
