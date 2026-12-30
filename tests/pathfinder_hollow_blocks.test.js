// A hopper, a cauldron or a composter is an open box: a bot can stand on one, but sinks into it a little and has
// to step up out again. The planner prices a step on to one (hollowCost), so it goes round when it can and walks
// over when that is the way. It does not dig one out of the floor to put a block of its own in its place, and a
// floor of them doesn't stop a bot that has no blocks to build with.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';
import { startTickPhase } from '../src/utils/tick.js';
import { installReflexes } from './helpers/tick_reflexes.js';

// A stone floor at y 69 with a strip of hoppers across it at x = 2.
const hopperStrip = (x, y) => y < 69 ? 'stone' : y === 69 ? (x === 2 ? 'hopper' : 'stone') : 'air';

test('a step on to a hopper costs more than one on to stone, and is no dig', t => {
    const bot = pathfinderBot({ blocks: hopperStrip, position: new Vec3(1.5, 70, 0.5) });
    t.after(() => bot.end());
    const movements = new pf.Movements(bot);
    const moves = movements.getNeighbors({ x: 1, y: 70, z: 0, remainingBlocks: 0, hash: '1,70,0' });
    const onto = (x, z) => moves.find(move => move.x === x && move.y === 70 && move.z === z);
    const hopper = onto(2, 0); const stone = onto(0, 0);
    assert.ok(hopper, 'there is a step on to the hopper');
    assert.deepEqual(hopper.toBreak, []);
    assert.deepEqual(hopper.toPlace, []);
    assert.equal(hopper.cost, stone.cost + movements.hollowCost);
});

test('a path goes round a single hopper in the floor', async t => {
    const oneHopper = (x, y, z) => y < 69 ? 'stone' : y === 69 ? (x === 2 && z === 0 ? 'hopper' : 'stone') : 'air';
    const bot = pathfinderBot({ blocks: oneHopper, position: new Vec3(0.5, 70, 0.5) });
    t.after(() => bot.end());
    const nodes = [];
    bot.on('path_update', ({ path }) => nodes.push(...path.map(p => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`)));
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(4, 70, 0));
    for (let tick = 0; tick < 200 && bot.pathfinder.goal; tick++) await bot.tick();
    assert.equal(bot.pathfinder.goal, null);
    assert.ok(!nodes.includes('2,70,0'), `stood on the hopper: ${nodes.join(' ')}`);
});

// A hopper's floor is a step up from, a composter's a jump up from.
for (const hollow of ['hopper', 'composter']) {
    test(`a bot with no blocks crosses a floor of ${hollow}s without digging one`, async t => {
        const strip = (x, y) => y < 69 ? 'stone' : y === 69 ? (x === 2 ? hollow : 'stone') : 'air';
        const bot = pathfinderBot({ blocks: strip, position: new Vec3(0.5, 70, 0.5) });
        t.after(() => bot.end());
        bot.pathfinder.movements.allowParkour = false; // no jumping over the strip
        bot.pathfinder.setGoal(new pf.goals.GoalBlock(4, 70, 0));
        for (let tick = 0; tick < 200 && bot.pathfinder.goal; tick++) {
            await bot.tick();
            bot.pending('dig')?.finish();
        }
        assert.deepEqual(bot.requests.filter(r => r.kind === 'dig').map(r => r.block.name), []);
        assert.equal(bot.pathfinder.goal, null, `the goal was reached: ${bot.entity.position}`);
    });
}

// The bot's reflexes run on the same tick, after the pathfinder, as they do in a game; the one that gets a bot out
// of a hollow block leaves a bot the pathfinder is walking to it. A walking bot goes over the rims of a hollow block;
// it drops into one where it stops on it, here to dig through the wall that is the next step of its path.
test('with the reflexes running, a bot digs on from inside a composter on its path', async t => {
    // a corridor along z 0 between walls, the composter at x 2 in its floor, and dirt across it at x 1
    const blocks = (x, y, z) => y < 69 ? 'stone' : y === 69 ? (x === 2 && z === 0 ? 'composter' : 'stone') :
        y > 71 ? 'air' : z !== 0 ? 'stone' : x === 1 ? 'dirt' : 'air';
    const bot = pathfinderBot({ blocks, position: new Vec3(4.5, 70, 0.5) });
    t.after(() => bot.end());
    bot.entities = {};
    // the bot's physics stays the last thing in the tick
    const physics = bot.listeners('physicsTick').at(-1);
    bot.off('physicsTick', physics);
    startTickPhase(bot, 'late');
    installReflexes(bot);
    bot.on('physicsTick', physics);
    bot.pathfinder.movements.allowParkour = false;
    let sank = false, turned_back = false;
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(0, 70, 0));
    for (let tick = 0; tick < 300 && bot.pathfinder.goal; tick++) {
        await bot.tick();
        if (tick % 10 === 9) bot.pending('dig')?.finish(); // a dig takes the server half a second
        if (bot.entity.position.y < 70) sank = true;
        // At the composter, it faces on along its path, toward -x: mineflayer's yaw is 0 toward -z and turns to
        // the left, so that is a yaw of pi/2. (Past the goal the pathfinder may turn back a step to stand on it.)
        if (bot.entity.position.x >= 2 && Math.cos(bot.entity.yaw - Math.PI / 2) < 0) turned_back = true;
    }
    assert.ok(sank, 'the bot stood in the composter');
    assert.ok(!turned_back, 'at the composter, the bot was turned back the way it came');
    assert.equal(bot.pathfinder.goal, null, `the goal was reached: ${bot.entity.position}`);
});
