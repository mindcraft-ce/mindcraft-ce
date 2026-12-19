// Not every dig leaves air. Ice over water turns to water, and so does any waterlogged block. Waiting for air,
// mineflayer never saw such a dig finish and aborted it after five seconds though the server had broken the
// block; the pathfinder took the water for news and threw its path away mid-dig, and later tried to dig the
// water a stale path still listed. A dug block that turns into water is a finished dig.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

const require = createRequire(import.meta.url);
const registry = require('minecraft-data')('1.21.11');

// mineflayer's digging plugin on a stand-in bot that records what it sends.
function diggingBot() {
    const bot = new EventEmitter();
    bot.packets = [];
    bot._client = { write: (name, packet) => bot.packets.push(packet) };
    bot.swingArm = () => {};
    bot.lookAt = () => Promise.resolve();
    require('mineflayer/lib/plugins/digging.js')(bot);
    bot.digTime = () => 5;
    return bot;
}
const block = (name, position) => ({ name, type: registry.blocksByName[name].id, boundingBox: name === 'water' ? 'empty' : 'block', position });

test('a dig that leaves water is finished, not aborted', async () => {
    for (const dug of ['ice', 'oak_slab']) { // oak_slab: a waterlogged one turns to water
        const bot = diggingBot();
        const position = new Vec3(1, 64, 1);
        const dig = bot.dig(block(dug, position), 'ignore');
        await new Promise(resolve => setTimeout(resolve, 20));
        bot.emit(`blockUpdate:${position}`, block(dug, position), block('water', position));
        await dig;
        assert.equal(bot.targetDigBlock, null, dug);
        assert.deepEqual(bot.packets.map(packet => packet.status), [0, 2], `${dug}: started and finished, never cancelled`);
    }
});

test('an update to another solid block mid-dig is not taken for the end of the dig', async () => {
    const bot = diggingBot();
    const position = new Vec3(1, 64, 1);
    let done = false;
    const dig = bot.dig(block('redstone_ore', position), 'ignore').then(() => { done = true; }, () => {});
    await new Promise(resolve => setTimeout(resolve, 20));
    bot.emit(`blockUpdate:${position}`, block('redstone_ore', position), block('stone', position));
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(done, false);
    bot.stopDigging();
    await dig;
});

// A stone floor at y 69 with a wall of ice two blocks high across x = 2.
const iceWall = (x, y) => y <= 69 ? 'stone' : x === 2 && y <= 71 ? 'ice' : x === 2 ? 'stone' : 'air';

test('the pathfinder takes ice it dug that turned to water for a finished dig, and goes on', async t => {
    const bot = pathfinderBot({ blocks: iceWall, position: new Vec3(0.5, 70, 0.5) });
    t.after(() => bot.end());
    const resets = [];
    bot.on('path_reset', reason => resets.push(reason));
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(4, 70, 0));
    const digs = [];
    for (let tick = 0; tick < 300 && bot.pathfinder.goal; tick++) {
        await bot.tick();
        const dig = bot.pending('dig');
        if (dig) { digs.push(dig); dig.finish('water'); }
    }
    assert.deepEqual(digs.map(dig => dig.block.name), ['ice', 'ice']);
    assert.ok(digs.every(dig => dig.settled), 'both digs answered');
    assert.deepEqual(resets, [], 'no path thrown away, no dig stopped');
    assert.equal(bot.pathfinder.goal, null, 'the goal was reached');
});

test('a block on the path that is water by the time the bot gets to it is passed by, not dug', async t => {
    const bot = pathfinderBot({ blocks: iceWall, position: new Vec3(0.5, 70, 0.5) });
    t.after(() => bot.end());
    // The ice the first path digs turns to water after that path was planned, without the pathfinder hearing of
    // it: a path handed on by a search that began before.
    const melted = [];
    bot.on('path_update', results => {
        if (melted.length) return;
        for (const cell of results.path.flatMap(node => node.toBreak)) {
            bot.world.setBlockStateId(new Vec3(cell.x, cell.y, cell.z), registry.blocksByName.water.defaultState);
            melted.push(`${cell}`);
        }
    });
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(4, 70, 0));
    const dug = [];
    for (let tick = 0; tick < 300 && bot.pathfinder.goal; tick++) {
        await bot.tick();
        const dig = bot.pending('dig');
        if (dig) { dug.push(dig.block.name); dig.finish(); }
    }
    assert.ok(melted.length > 0, 'the first path digs through the ice');
    assert.ok(!dug.includes('water'), `no dig of the water: ${dug.join(', ')}`);
    assert.equal(bot.pathfinder.goal, null, 'the goal was reached');
});
