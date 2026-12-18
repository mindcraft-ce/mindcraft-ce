// What the pathfinder builds with, when a path needs a block placed: dirt and cobblestone, which a bot gathers
// by the stack and needs for nothing else. Other building blocks only when asked for (scaffoldWithBuildingBlocks):
// they are what crafting and building take, planks for a crafting table, logs, glass. The blocks counted for a
// search and the block picked to place come from the same list, so a search never plans a bridge or pillar out
// of blocks the executor then won't place.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

const flat = (x, y) => y <= 69 ? 'stone' : 'air';
const carrying = items => pathfinderBot({ blocks: flat, position: new Vec3(0.5, 70, 0.5), items });

test('planks, logs and glass are not built with by default', t => {
    const bot = carrying([{ name: 'oak_planks', count: 4 }, { name: 'oak_log', count: 3 }, { name: 'glass', count: 8 }]);
    t.after(() => bot.end());
    const movements = new pf.Movements(bot);
    assert.equal(movements.countScaffoldingItems(), 0);
    assert.equal(movements.getScaffoldingItem(), null);
});

test('dirt and cobblestone are', t => {
    const bot = carrying([{ name: 'oak_planks', count: 4 }, { name: 'cobblestone', count: 5 }]);
    t.after(() => bot.end());
    const movements = new pf.Movements(bot);
    assert.equal(movements.countScaffoldingItems(), 5);
    assert.equal(movements.getScaffoldingItem().name, 'cobblestone');
});

test('other building blocks when asked for, and never sand or gravel, which fall', t => {
    const bot = carrying([{ name: 'stone_bricks', count: 6 }, { name: 'sand', count: 9 }, { name: 'gravel', count: 9 }]);
    t.after(() => bot.end());
    const movements = new pf.Movements(bot);
    assert.equal(movements.countScaffoldingItems(), 0);
    movements.scaffoldWithBuildingBlocks = true;
    assert.equal(movements.countScaffoldingItems(), 6, 'what is counted');
    assert.equal(movements.getScaffoldingItem().name, 'stone_bricks', 'is what is placed');
    movements.scafoldingBlocks = [];
    assert.equal(movements.countScaffoldingItems(), 0, 'an empty list still means no building at all');
    assert.equal(movements.getScaffoldingItem(), null);
});

test('with only gravel the bot plans no bridge, and does not plan the same one every tick', async t => {
    // a gap three blocks wide, two deep, between the bot and its goal, with no way round
    const gap = (x, y) => y <= 67 ? 'stone' : (x >= 2 && x <= 4) ? 'air' : y <= 69 ? 'stone' : 'air';
    const bot = pathfinderBot({ blocks: gap, position: new Vec3(0.5, 70, 0.5), items: [{ name: 'gravel', count: 32 }] });
    t.after(() => bot.end());
    const statuses = [];
    bot.on('path_update', results => statuses.push(results.status));
    const resets = [];
    bot.on('path_reset', reason => resets.push(reason));
    bot.pathfinder.movements.allowParkour = false;
    bot.pathfinder.movements.canDig = false;
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(6, 70, 0));
    for (let tick = 0; tick < 60; tick++) await bot.tick();
    assert.ok(!resets.includes('no_scaffolding_blocks'), `reset ${resets.filter(r => r === 'no_scaffolding_blocks').length} times for want of blocks`);
    assert.equal(bot.requests.filter(r => r.kind === 'place').length, 0);
});
