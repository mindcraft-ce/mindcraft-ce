// The pathfinder asks the server for one dig or one placement at a time. A placement still waiting for its
// answer when the path it was for is dropped is still the bot's: its block may yet appear, under the bot or in
// the cell the next path digs through, and the hand is on it. The next path's first dig or placement waits for
// that answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

async function tickUntil(bot, check, limit = 100) {
    for (let tick = 0; tick < limit; tick++) {
        if (check()) return;
        await bot.tick();
    }
    assert.fail('timed out waiting');
}

test('a dig waits for the answer to a placement of a dropped path', async t => {
    // A wall two blocks high across x = 2.
    const wall = (x, y) => y <= 69 ? 'stone' : x === 2 && y <= 71 ? 'stone' : 'air';
    const bot = pathfinderBot({ blocks: wall, position: new Vec3(0.5, 70, 0.5), items: [{ name: 'dirt', count: 16 }] });
    t.after(() => bot.end());
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(0, 72, 0)); // two blocks up: a pillar
    await tickUntil(bot, () => bot.pending('place'));
    const placement = bot.pending('place');
    // Sent somewhere else, through the wall (building nothing), with the block not yet answered for.
    const digOnly = new pf.Movements(bot);
    digOnly.scafoldingBlocks = [];
    bot.pathfinder.setMovements(digOnly);
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(4, 70, 0));
    for (let tick = 0; tick < 20; tick++) await bot.tick();
    assert.equal(bot.pending('dig'), undefined, 'no dig while the placement is unanswered');
    placement.fail();
    await tickUntil(bot, () => bot.pending('dig'), 60);
    assert.equal(bot.requests.filter(r => !r.settled).length, 1, 'the dig, and nothing beside it');
});

test('a placement waits for the answer to a placement of a dropped path', async t => {
    const flat = (x, y) => y <= 69 ? 'stone' : 'air';
    const bot = pathfinderBot({ blocks: flat, position: new Vec3(0.5, 70, 0.5), items: [{ name: 'dirt', count: 16 }] });
    t.after(() => bot.end());
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(0, 72, 0)); // two blocks up: a pillar
    await tickUntil(bot, () => bot.pending('place'));
    const first = bot.pending('place');
    bot.setBlock(new Vec3(1, 70, 0), 'dirt'); // a block changes beside the pillar: the path is dropped
    for (let tick = 0; tick < 20; tick++) await bot.tick();
    assert.equal(bot.requests.filter(r => r.kind === 'place').length, 1, 'no second placement while the first is unanswered');
    first.finish();
    await tickUntil(bot, () => bot.requests.filter(r => r.kind === 'place').length === 2, 60);
});
