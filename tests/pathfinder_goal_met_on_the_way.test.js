// The pathfinder keeps the path it is walking through its own digs, and the search behind that path goes on
// with the world as it was. A goal to see a buried block (GoalLookAtBlock, how blocks are collected) can't be
// met in that world: every face is covered. Its search runs out of time while the bot walks its best guess,
// which heads into the block itself. The digs on the way bare one of the block's faces long before that. The
// goal is met there, and the bot stops: it doesn't dig the block it was sent to look at.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

// Open ground on a stone floor (y 69), and a 3x3x3 cube of stone at x 5..7 with iron ore in its middle.
function buriedOre(x, y, z) {
    if (y <= 69) return 'stone';
    if (x === 6 && y === 71 && z === 0) return 'deepslate_iron_ore';
    if (x >= 5 && x <= 7 && y <= 72 && z >= -1 && z <= 1) return 'stone';
    return 'air';
}

test('a goal met part way along the path ends the walk there, before it digs the block it was to look at', async t => {
    // Blocks to build with make the search too wide to finish in its time, as it is in an open world.
    const items = [{ name: 'dirt', count: 32 }, { name: 'diamond_pickaxe', count: 1 }];
    const bot = pathfinderBot({ blocks: buriedOre, position: new Vec3(0.5, 70, 0.5), items });
    t.after(() => bot.end());
    const ore = new Vec3(6, 71, 0);
    let reached = false;
    bot.on('goal_reached', () => { reached = true; });
    bot.pathfinder.setGoal(new pf.goals.GoalLookAtBlock(ore, bot.world, { reach: 4 }));
    const dug = [];
    for (let tick = 0; tick < 300 && !reached; tick++) {
        await bot.tick();
        const dig = bot.pending('dig');
        if (dig) { dug.push(dig.block.position.toString()); dig.finish(); }
    }
    assert.ok(!dug.includes(ore.toString()), `dug the ore itself: ${dug.join(' ')}`);
    assert.ok(reached, `no goal_reached; dug ${dug.join(' ')}`);
    assert.equal(bot.pathfinder.goal, null);
    assert.equal(bot.pathfinder.isMoving(), false);
    assert.ok(bot.entity.position.distanceTo(ore.offset(0.5, 0, 0.5)) < 3, 'stands within reach of a bared face');
});
