// The server's update of a block the pathfinder dug is the end of that dig. When the path is dropped on that
// update (the path is not kept through its own changes, or the change is not one it counted on), the dig is
// over all the same. Stopping it then would send the server a cancel for a block it has already broken, and
// lose what the dig leaves to do: waiting for the sand it brought down to land.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

// A wall two blocks high across x = 1, on a stone floor.
const wall = (x, y) => y <= 69 ? 'stone' : x === 1 && y <= 71 ? 'stone' : 'air';
// A passage two blocks high under bedrock, blocked by stone at x = 1 with sand over it.
const underSand = (x, y) => y <= 69 ? 'stone' : y <= 71 ? (x === 1 ? 'stone' : 'air') : x === 1 && y === 72 ? 'sand' : 'bedrock';

test('a dig whose update drops the path is finished, not called off', async t => {
    const bot = pathfinderBot({ blocks: wall, position: new Vec3(0.5, 70, 0.5) });
    t.after(() => bot.end());
    bot.pathfinder.keepPathOnOwnChanges = false; // every change, the path's own too, drops the path
    const aborted = [];
    bot.on('diggingAborted', block => aborted.push(block.position.toString()));
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(3, 70, 0));
    for (let tick = 0; tick < 200 && bot.pathfinder.goal; tick++) {
        await bot.tick();
        bot.pending('dig')?.finish();
    }
    assert.deepEqual(aborted, [], 'no dig called off');
    assert.deepEqual(bot.requests.filter(r => r.kind === 'dig' && r.aborted).map(r => r.block.position.toString()), []);
    assert.equal(bot.pathfinder.goal, null, 'the goal was reached');
});

test('sand a dig brings down is waited for, when the dig\'s update dropped the path', async t => {
    const bot = pathfinderBot({ blocks: underSand, position: new Vec3(0.5, 70, 0.5) });
    t.after(() => bot.end());
    bot.pathfinder.keepPathOnOwnChanges = false;
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(3, 70, 0));
    let dig;
    for (let tick = 0; tick < 100 && !dig; tick++) {
        await bot.tick();
        dig = bot.pending('dig');
    }
    assert.equal(dig?.block.position.toString(), '(1, 71, 0)', 'the top of the wall, under the sand, is dug first');
    // The server breaks the block, and in the same moment the sand over it turns into a falling block.
    dig.finish();
    bot.setBlock(new Vec3(1, 72, 0), 'air');
    bot.entities[1] = { id: 1, name: 'falling_block', position: new Vec3(1.5, 71.8, 0.5) };
    await new Promise(resolve => setImmediate(resolve)); // the packets of a tick are handled before the next tick
    const digs = bot.requests.length;
    for (let tick = 0; tick < 10; tick++) {
        await bot.tick();
        bot.entities[1].position.y -= 0.05;
    }
    assert.deepEqual(bot.requests.slice(digs).map(r => r.block.position.toString()), [], 'nothing dug under the falling sand');
    assert.ok(bot.entity.position.x < 0.8, `the bot stays out of the hole: ${bot.entity.position}`);
    // It lands in the hole, and the bot digs it out and goes on.
    delete bot.entities[1];
    bot.setBlock(new Vec3(1, 71, 0), 'sand');
    for (let tick = 0; tick < 200 && bot.pathfinder.goal; tick++) {
        await bot.tick();
        bot.pending('dig')?.finish();
    }
    assert.equal(bot.pathfinder.goal, null, 'the goal was reached');
});
