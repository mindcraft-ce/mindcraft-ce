// SPDX-License-Identifier: CC0-1.0
// goToPosition stops a walk whose pathfinder is digging a block the held tool can't harvest, so the bot
// doesn't spend a long time on stone by hand. But a block that can't be harvested still breaks: snow drops
// nothing without a shovel and breaks by hand in half a second. Stopping for it ended every walk across
// snowy ground at the first snow layer in the way.
import test from 'node:test';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import prismarineBlock from 'prismarine-block';
import { Vec3 } from 'vec3';
import settings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import { initBot } from '../src/utils/mcdata.js';
import { goToPosition } from '../src/agent/library/skills.js';

const version = '1.21.11';

// A bot whose pathfinder, once it sets off, digs `blockName` for a while and then arrives, unless its goal is taken
// away. It holds `heldName`, or nothing.
function diggingBot(blockName, heldName = null) {
    const registry = minecraftData(version);
    const Block = prismarineBlock(registry);
    const block = Block.fromStateId(registry.blocksByName[blockName].defaultState, 0);
    const calls = { stopped: false };
    const bot = {
        registry,
        version,
        game: { minY: -64 },
        entity: { position: new Vec3(0, 64, 0) },
        output: '',
        heldItem: heldName ? { type: registry.itemsByName[heldName].id, name: heldName } : null,
        modes: { isOn: () => false },
        blockAt: () => null,
        // As mineflayer works it out: with what is in hand, on the ground, out of water.
        digTime: target => target.digTime(heldName ? registry.itemsByName[heldName].id : null, false, false, false, [], {}),
        stopDigging: () => {},
        pathfinder: {
            *getPathFromTo() { yield { result: { status: 'success', path: [] } }; },
            setMovements(movements) { calls.movements = movements; },
            bestHarvestTool: () => null,
            stop() {},
            setGoal(goal) { if (goal === null) calls.stopped = true; },
            goto() {
                bot.targetDigBlock = block;
                return new Promise((resolve, reject) => {
                    const done = setTimeout(() => { bot.targetDigBlock = null; bot.entity.position = new Vec3(5, 64, 0); resolve(); }, 1500);
                    const watch = setInterval(() => {
                        if (!calls.stopped) return;
                        clearTimeout(done); clearInterval(watch);
                        reject(new Error('stopped'));
                    }, 50);
                    setTimeout(() => clearInterval(watch), 1600);
                });
            },
        },
    };
    return { bot, calls };
}

test('a walk through snow without a shovel goes on, and one through stone by hand stops', async () => {
    // Load the game data the skills need, the way a real bot would on login.
    setSettings({ ...settings, minecraft_version: version, minecraft_edition: 'java', host: '127.0.0.1', port: 1, auth: 'offline' });
    const loader = initBot('GameData');
    loader.on('error', () => {});
    loader.emit('login');
    loader.end();

    const snow = diggingBot('snow');
    assert.equal(await goToPosition(snow.bot, 5, 64, 0, 1), true);
    assert.equal(snow.calls.stopped, false, 'snow breaks by hand in half a second');
    assert.doesNotMatch(snow.bot.output, /Cannot break/);

    const stone = diggingBot('stone');
    assert.equal(await goToPosition(stone.bot, 5, 64, 0, 1), false);
    assert.equal(stone.calls.stopped, true, 'stone by hand takes seven and a half seconds');
    assert.match(stone.bot.output, /Cannot break stone with current tools/);

    // A full snow block too, which a route digs through where a layer would be walked over.
    const block = diggingBot('snow_block');
    assert.equal(await goToPosition(block.bot, 5, 64, 0, 1), true);
    assert.equal(block.calls.stopped, false, 'a snow block breaks by hand in a moment');
});

test('a block the tool can\'t harvest stops the walk even when it would break quickly, so it isn\'t wasted', async () => {
    // Diamond ore with a gold pickaxe breaks in about a second and drops nothing: dug, the diamond is gone.
    const registry = minecraftData(version);
    const Block = prismarineBlock(registry);
    const ore = Block.fromStateId(registry.blocksByName.diamond_ore.defaultState, 0);
    const gold = registry.itemsByName.golden_pickaxe.id;
    assert.ok(!ore.canHarvest(gold));
    assert.ok(ore.digTime(gold, false, false, false, [], {}) <= 2000, 'it is quick to break');

    const { bot, calls } = diggingBot('diamond_ore', 'golden_pickaxe');
    assert.equal(await goToPosition(bot, 5, 64, 0, 1), false);
    assert.equal(calls.stopped, true, 'the walk stopped before the ore was dug');
    assert.match(bot.output, /Cannot break diamond_ore with current tools/);
});

test('snow can\'t be harvested by hand but breaks quickly, which is why the check lets it be dug', () => {
    const registry = minecraftData(version);
    const Block = prismarineBlock(registry);
    const snow = Block.fromStateId(registry.blocksByName.snow.defaultState, 0);
    const stone = Block.fromStateId(registry.blocksByName.stone.defaultState, 0);
    assert.ok(!snow.canHarvest(null));
    assert.ok(snow.digTime(null, false, false, false, [], {}) <= 2000);
    assert.ok(!stone.canHarvest(null));
    assert.ok(stone.digTime(null, false, false, false, [], {}) > 2000);
});

test('route planning leaves out what the walk would stop digging, so it goes round stone it has no pickaxe for', async () => {
    // The walk is stopped at a block it can't harvest and would take long to break. A plan that digs through one
    // is stopped at its first block, and planned the same way on every try after: the bot never gets past.
    const { bot, calls } = diggingBot('snow');
    await goToPosition(bot, 5, 64, 0, 1);
    const Block = prismarineBlock(bot.registry);
    const at = name => Object.assign(Block.fromStateId(bot.registry.blocksByName[name].defaultState, 0), { position: new Vec3(1, 64, 0) });
    assert.equal(calls.movements.exclusionBreak(at('stone')), 100, 'stone by hand is left out');
    assert.equal(calls.movements.exclusionBreak(at('snow')), 0, 'snow by hand is dug');
    assert.equal(calls.movements.exclusionBreak(at('dirt')), 0, 'and dirt, which a hand harvests');

    // With a gold pickaxe, diamond ore is left out too: the walk would stop at it, quick to break as it is.
    const gold = diggingBot('snow', 'golden_pickaxe');
    gold.bot.pathfinder.bestHarvestTool = () => gold.bot.heldItem;
    await goToPosition(gold.bot, 5, 64, 0, 1);
    assert.equal(gold.calls.movements.exclusionBreak(at('diamond_ore')), 100, 'diamond ore with a gold pickaxe is left out');
    assert.equal(gold.calls.movements.exclusionBreak(at('stone')), 0, 'stone with one is dug');
});
