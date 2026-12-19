// A search that runs out of time hands over a path to the nearest place it found, and the bot walks it and
// searches again from its end. The new path can go back over nodes the bot passed on the old one, as it does out
// of a dead end. Those nodes are ahead of the bot on the new path, not behind it: the new path is walked from
// where the bot stands, not cut short to a node past them, which the bot would head for through the wall.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

// Passages one block wide in bedrock: east from the bot to a dead end at x 6, and from x 1 north to z -6 and
// east to the goal at (8, -6). The dead end is nearer the goal as the crow flies.
const open = new Set();
for (let x = 0; x <= 6; x++) open.add(`${x},0`);
for (let z = 0; z >= -6; z--) open.add(`1,${z}`);
for (let x = 1; x <= 8; x++) open.add(`${x},-6`);
const passages = (x, y, z) => (y === 70 || y === 71) && open.has(`${x},${z}`) ? 'air' : 'bedrock';

test('the path of a search started again after a timed-out one is walked from where the bot is', async t => {
    const bot = pathfinderBot({ blocks: passages, position: new Vec3(0.5, 70, 0.5) });
    t.after(() => bot.end());
    // a search that thinks a little each tick, and runs out of time before it finds the way round
    bot.pathfinder.tickTimeout = 0.5;
    bot.pathfinder.thinkTimeout = 5;
    let timedOut = false;
    const after = []; // the first node of each path after the timeout, and where the bot was
    bot.on('path_update', results => {
        if (timedOut && results.path.length) after.push([results.path[0], bot.entity.position.clone()]);
        if (results.status === 'timeout' && !timedOut) {
            timedOut = true;
            bot.pathfinder.thinkTimeout = 5000; // the next search finds the way
        }
    });
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(8, 70, -6));
    for (let tick = 0; tick < 400 && bot.pathfinder.goal; tick++) await bot.tick();
    assert.ok(timedOut, 'the first search ran out of time');
    assert.ok(after.length > 0);
    for (const [node, at] of after) {
        assert.ok(Math.abs(node.x - at.x) <= 1.5 && Math.abs(node.z - at.z) <= 1.5,
            `a path starting at ${node.x},${node.z} for a bot at ${at.x.toFixed(1)},${at.z.toFixed(1)}`);
    }
    assert.equal(bot.pathfinder.goal, null, 'the goal was reached');
});
