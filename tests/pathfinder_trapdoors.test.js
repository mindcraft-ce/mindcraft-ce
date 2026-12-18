// A trapdoor is opened by a click, and the pathfinder clicks one only where it climbs a ladder up through
// it (getMoveClimbUpThroughTrapdoor), and only with room over it for the bot's head. Any other move that goes
// through a closed one digs it, as through any other block: a path planned through it with neither a dig nor a
// click walks the bot into the shut hatch until it is stuck. And one closed on the floor is stood on, not
// opened in front of the bot, where its panel swings up into the way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

const require = createRequire(import.meta.url);

// A stand-in bot in a world of `blocks`, with oak trapdoors put in, closed, at the given positions and halves.
function withTrapdoors(blocks, trapdoors) {
    const bot = pathfinderBot({ blocks, position: new Vec3(0.5, 70, 0.5) });
    const Block = require('prismarine-block')(bot.registry);
    for (const [pos, half] of trapdoors) {
        const state = Block.fromProperties('oak_trapdoor', { facing: 'north', half, open: false, powered: false, waterlogged: false }, 0).stateId;
        bot.world.setBlockStateId(pos, state);
    }
    return bot;
}

const neighbors = (bot, x, y, z) => new pf.Movements(bot).getNeighbors({ x, y, z, remainingBlocks: 0, hash: `${x},${y},${z}` });
const at = (moves, x, y, z) => moves.filter(move => move.x === x && move.y === y && move.z === z);
const clicks = move => move.toPlace.filter(place => place.useOne).map(place => `${place.x},${place.y},${place.z}`);
const digs = move => move.toBreak.map(pos => `${pos.x},${pos.y},${pos.z}`);

// A ladder up the north face of a stone wall at z = 1, from the stone floor (y 69) to a hatch at y 72.
const shaft = (x, y, z) => y <= 69 ? 'stone' : z === 1 ? 'stone' : x === 0 && z === 0 && y <= 71 ? 'ladder' : 'air';

test('up a ladder under a closed hatch, the climb clicks it open and a plain step up digs it', t => {
    const bot = withTrapdoors(shaft, [[new Vec3(0, 72, 0), 'top']]);
    t.after(() => bot.end());
    const moves = neighbors(bot, 0, 70, 0);
    const [up] = at(moves, 0, 71, 0);
    assert.ok(up, 'a step up the ladder');
    assert.deepEqual(digs(up), ['0,72,0'], 'the step up puts the bot\'s head in the hatch: it digs it');
    const [climb] = at(moves, 0, 72, 0);
    assert.ok(climb, 'a climb up through the hatch');
    assert.deepEqual(clicks(climb), ['0,72,0']);
    assert.ok(climb.cost < up.cost, `the climb (${climb.cost}) is the cheaper way past the hatch than the dig (${up.cost})`);
});

test('no climb up through a hatch with no room over it for the head', t => {
    // Stone on the hatch can't be dug from under it, while it is shut: the hatch is dug instead.
    const roofed = (x, y, z) => x === 0 && y === 73 && z === 0 ? 'stone' : shaft(x, y, z);
    const bot = withTrapdoors(roofed, [[new Vec3(0, 72, 0), 'top']]);
    t.after(() => bot.end());
    const moves = neighbors(bot, 0, 70, 0);
    assert.deepEqual(at(moves, 0, 72, 0), [], 'a climb into a hatch with stone over it');
    assert.deepEqual(at(moves, 0, 71, 0).map(digs), [['0,72,0']]);
});

test('down through a closed trapdoor in the floor digs it', t => {
    // The bot stands on a closed top-half trapdoor at y 69, over a room two blocks high.
    const room = (x, y) => y <= 66 ? 'stone' : y <= 69 && (x !== 0) ? 'stone' : 'air';
    const bot = withTrapdoors(room, [[new Vec3(0, 69, 0), 'top']]);
    t.after(() => bot.end());
    const [down] = at(neighbors(bot, 0, 70, 0), 0, 67, 0);
    assert.ok(down, 'a way down to the floor of the room');
    assert.deepEqual(digs(down), ['0,69,0']);
});

test('a step forward into a closed trapdoor at head height digs it', t => {
    const bot = withTrapdoors((x, y) => y <= 69 ? 'stone' : 'air', [[new Vec3(1, 71, 0), 'top']]);
    t.after(() => bot.end());
    const [forward] = at(neighbors(bot, 0, 70, 0), 1, 70, 0);
    assert.ok(forward, 'a step forward');
    assert.deepEqual(digs(forward), ['1,71,0']);
});

test('a closed trapdoor on the floor ahead is stepped on, not opened', t => {
    const bot = withTrapdoors((x, y) => y <= 69 ? 'stone' : 'air', [[new Vec3(1, 70, 0), 'bottom']]);
    t.after(() => bot.end());
    const moves = neighbors(bot, 0, 70, 0);
    assert.deepEqual(moves.flatMap(clicks), [], 'nothing clicked');
    assert.ok(at(moves, 1, 71, 0).length > 0, 'a step up on to it');
});
