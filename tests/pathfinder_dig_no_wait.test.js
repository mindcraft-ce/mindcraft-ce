// bot.dig resolves on the server's own update of the block (the mineflayer patch writes no air ahead of it), so
// when a dig of the pathfinder's has ended the block is gone on the server as well. The next step begins at once:
// there is nothing more to wait for, and a wait after every block makes a tunnel crawl.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

// Solid stone, but for the two cells the bot stands in.
const solid = (x, y, z) => (x === 0 && z === 0 && (y === 70 || y === 71)) ? 'air' : 'stone';

test('a tunnel is dug block after block, with no wait after each dig', async t => {
    const bot = pathfinderBot({ blocks: solid, position: new Vec3(0.5, 70, 0.5) });
    t.after(() => bot.end());
    const resets = [];
    bot.on('path_reset', reason => resets.push(reason));
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(4, 70, 0));
    const digs = []; // [position, tick the dig was asked for]
    let tick = 0;
    for (; tick < 200 && bot.pathfinder.goal; tick++) {
        await bot.tick();
        const dig = bot.pending('dig');
        if (dig) { digs.push([dig.block.position.toString(), tick]); dig.finish(); }
    }
    assert.equal(bot.pathfinder.goal, null, 'the goal was reached');
    assert.deepEqual(digs.map(([at]) => at), ['(1, 71, 0)', '(1, 70, 0)', '(2, 71, 0)', '(2, 70, 0)',
        '(3, 71, 0)', '(3, 70, 0)', '(4, 71, 0)', '(4, 70, 0)']);
    // The two blocks of a step, one right after the other: the dig is answered after a tick, and the next is
    // asked for on the tick after that.
    for (let i = 0; i < digs.length; i += 2) assert.ok(digs[i + 1][1] - digs[i][1] <= 2, `${digs[i][0]}: ${digs[i + 1][1] - digs[i][1]} ticks`);
    assert.ok(tick < 40, `four blocks of tunnel took ${tick} ticks`);
    assert.deepEqual(resets, [], 'the path is kept through its own digs');
});
