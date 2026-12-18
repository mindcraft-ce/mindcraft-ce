// A hopper, a cauldron or a composter is an open box: a bot can stand on one, but sinks into it a little and has
// to step up out again. The planner prices a step on to one (hollowCost), so it goes round when it can and walks
// over when that is the way. It does not dig one out of the floor to put a block of its own in its place, and a
// floor of them doesn't stop a bot that has no blocks to build with.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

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
