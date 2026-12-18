// A placement can still be waiting for the server's answer, and a dig can still be under way, when the path they
// were for is dropped: a block changed nearby, or the goal moved. The next path starts work of its own. What
// comes of the old placement or dig after that is no longer the path's business: it must not reset the new path,
// let go of a lock the new path holds, or clear its building flag.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

const flat = (x, y) => y <= 69 ? 'stone' : 'air';

async function tickUntil(bot, check, limit = 100) {
    for (let tick = 0; tick < limit; tick++) {
        if (check()) return;
        await bot.tick();
    }
    assert.fail('timed out waiting');
}

test('a placement answered after its path was dropped leaves the next placement alone', async t => {
    const bot = pathfinderBot({ blocks: flat, position: new Vec3(0.5, 70, 0.5), items: [{ name: 'dirt', count: 16 }] });
    t.after(() => bot.end());
    const resets = [];
    bot.on('path_reset', reason => resets.push(reason));
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(0, 72, 0)); // two blocks up: a pillar
    await tickUntil(bot, () => bot.pending('place'));
    const first = bot.pending('place');
    // A block changes beside the pillar: the path is dropped. The next one places a block of its own, once the
    // first is answered (see pathfinder_one_at_a_time.test.js).
    bot.setBlock(new Vec3(1, 70, 0), 'dirt');
    await bot.tick(2);
    resets.length = 0;
    first.fail(); // the server refuses the first placement, late
    await tickUntil(bot, () => bot.requests.filter(r => r.kind === 'place').length === 2);
    const second = bot.requests.filter(r => r.kind === 'place')[1];
    assert.deepEqual(resets, [], 'the late refusal resets nothing');
    assert.equal(bot.pathfinder.isBuilding(), true, 'the second placement is under way');
    await bot.tick(2);
    assert.equal(second.settled, false);
    assert.equal(bot.requests.filter(r => r.kind === 'place' && !r.settled).length, 1, 'and no third has begun beside it');
});

test('a dig stopped with its path does not reset the next path', async t => {
    // A wall two blocks high across x = 2.
    const wall = (x, y) => y <= 69 ? 'stone' : x === 2 && y <= 71 ? 'stone' : 'air';
    const bot = pathfinderBot({ blocks: wall, position: new Vec3(0.5, 70, 0.5) });
    t.after(() => bot.end());
    const resets = [];
    bot.on('path_reset', reason => resets.push(reason));
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(4, 70, 0));
    await tickUntil(bot, () => bot.pending('dig'));
    // Something falls beside the path while the bot digs: the path is dropped and the dig stopped with it.
    bot.setBlock(new Vec3(1, 71, 1), 'sand');
    await bot.tick(2);
    assert.deepEqual(resets.filter(reason => reason === 'dig_error'), [], 'the stopped dig is no error of the next path');
    assert.equal(bot.pathfinder.isMining(), bot.requests.some(r => r.kind === 'dig' && !r.settled));
});
