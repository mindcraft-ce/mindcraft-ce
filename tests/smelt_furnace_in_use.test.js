// SPDX-License-Identifier: CC0-1.0
// smeltItem leaves alone a furnace that is busy with someone else's smelt: it reads the furnace's slots before
// it takes anything out. And however it ends, it closes the furnace's window and takes back a furnace it placed
// itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Vec3 from 'vec3';
import registryFactory from 'prismarine-registry';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';

// smeltItem reads smelting data from mcdata.js, which loads its game data when a bot logs in. A bot pointed
// at a closed port never connects; telling it that it logged in loads the data all the same.
async function loadGameData() {
    setSettings({ ...rootSettings, host: '127.0.0.1', port: 1, auth: 'offline' });
    const mc = await import('../src/utils/mcdata.js');
    const bot = mc.initBot('GameData');
    bot.on('error', () => {});
    bot.emit('login');
    bot.end();
    return mc;
}

/**
 * A bot carrying raw iron and coal, beside a furnace at (1, 64, 0). `slots` is what the furnace holds, as
 * {input, fuel, output}, each {name, count} or absent; `lit` is whether it burns. Every take from the
 * furnace is recorded, and so is every window the bot closes.
 */
function smelter(mc, { slots = {}, lit = false, takeOutputFails = false } = {}) {
    const item = stack => stack && { ...stack, type: mc.getItemId(stack.name) };
    const held = [{ name: 'raw_iron', count: 4, type: mc.getItemId('raw_iron') }, { name: 'coal', count: 2, type: mc.getItemId('coal') }];
    const furnaceBlock = { name: 'furnace', type: mc.getBlockId('furnace'), position: new Vec3(1, 64, 0),
        getProperties: () => ({ lit }) };
    const taken = [];
    const closed = [];
    const window = {
        inputItem: () => item(slots.input), fuelItem: () => item(slots.fuel), outputItem: () => item(slots.output),
        takeOutput: () => {
            if (takeOutputFails) return Promise.reject(new Error('the inventory is full'));
            taken.push(['output', slots.output]);
            const out = item(slots.output);
            delete slots.output;
            return Promise.resolve(out);
        },
        takeInput: () => { taken.push(['input', slots.input]); const out = item(slots.input); delete slots.input; return Promise.resolve(out); },
        takeFuel: () => { taken.push(['fuel', slots.fuel]); const out = item(slots.fuel); delete slots.fuel; return Promise.resolve(out); },
        putFuel: () => Promise.resolve(),
        // It cooks at once.
        putInput: (_type, _meta, count) => { slots.output = { name: 'iron_ingot', count }; return Promise.resolve(); },
    };
    const bot = Object.assign(new EventEmitter(), {
        output: '', interrupt_code: false,
        entity: { position: new Vec3(0.5, 64, 0.5) },
        inventory: { slots: held, items: () => held, findInventoryItem: () => null },
        blockAt: position => (position.equals(furnaceBlock.position) ? furnaceBlock : null),
        lookAt: () => Promise.resolve(),
        openFurnace: () => Promise.resolve(window),
        closeWindow: closing => { closed.push(closing); },
    });
    return { bot, furnaceBlock, window, taken, closed };
}

test('a lit furnace smelting another kind of item is left alone, its output too', async () => {
    const mc = await loadGameData();
    const { smeltItem } = await import('../src/agent/library/skills.js');
    const { bot, furnaceBlock, window, taken, closed } = smelter(mc, {
        lit: true, slots: { input: { name: 'raw_gold', count: 5 }, fuel: { name: 'coal', count: 1 }, output: { name: 'gold_ingot', count: 3 } },
    });
    assert.equal(await smeltItem(bot, 'raw_iron', 1, furnaceBlock), false);
    assert.match(bot.output, /The furnace is currently smelting raw_gold/);
    // The way to empty it is named as the model can call it: the command, and the skill in generated code.
    assert.match(bot.output, /empty this one with !clearFurnace \(skills\.clearNearestFurnace in code\)/);
    const { getCommand } = await import('../src/agent/commands/index.js');
    assert.ok(getCommand('!clearFurnace'), 'the command it names exists');
    assert.equal(typeof (await import('../src/agent/library/skills.js')).clearNearestFurnace, 'function', 'and the skill');
    assert.deepEqual(taken, [], 'nothing was taken out of the furnace');
    assert.deepEqual(closed, [window], 'and its window was closed');
});

test('a cold furnace\'s leftovers are still cleared out before smelting', async () => {
    const mc = await loadGameData();
    const { smeltItem } = await import('../src/agent/library/skills.js');
    const { bot, furnaceBlock, taken } = smelter(mc, {
        slots: { input: { name: 'raw_gold', count: 1 }, output: { name: 'gold_ingot', count: 3 } },
    });
    assert.equal(await smeltItem(bot, 'raw_iron', 1, furnaceBlock), true);
    assert.deepEqual(taken.slice(0, 2), [['output', { name: 'gold_ingot', count: 3 }], ['input', { name: 'raw_gold', count: 1 }]]);
    assert.match(bot.output, /Successfully smelted raw_iron, got 1 iron_ingot/);
});

test('the furnace window is closed when taking from it throws', async () => {
    const mc = await loadGameData();
    const { smeltItem } = await import('../src/agent/library/skills.js');
    const { bot, furnaceBlock, window, closed } = smelter(mc, {
        takeOutputFails: true, slots: { output: { name: 'iron_ingot', count: 2 } },
    });
    await assert.rejects(smeltItem(bot, 'raw_iron', 1, furnaceBlock), /the inventory is full/);
    assert.deepEqual(closed, [window]);
});

test('a furnace it placed that would not open is taken back', async () => {
    const mc = await loadGameData();
    const { smeltItem } = await import('../src/agent/library/skills.js');
    const { bot } = smelter(mc);
    // No furnace about, one carried: it is placed with /setblock and found where it went.
    const spot = new Vec3(2, 64, 0);
    let placed = false;
    bot.inventory.items().push({ name: 'furnace', count: 1, type: mc.getItemId('furnace') });
    bot.modes = { isOn: name => name === 'cheat', pause: () => {} };
    bot.chat = message => { if (message.startsWith('/setblock')) placed = true; };
    bot.findBlocks = ({ matching }) => {
        if (typeof matching === 'function') return [spot];
        return placed && [].concat(matching).includes(mc.getBlockId('furnace')) ? [spot] : [];
    };
    const block = (name, position) => ({ name, type: mc.getBlockId(name), position, drops: name === 'air' ? [] : [1],
        diggable: name !== 'air', boundingBox: name === 'air' ? 'empty' : 'block',
        shapes: name === 'air' ? [] : [[0, 0, 0, 1, 1, 1]], getProperties: () => ({}) });
    bot.blockAt = position => {
        if (position.y < 64) return block('stone', position);
        return block(placed && position.equals(spot) ? 'furnace' : 'air', position);
    };
    bot.openFurnace = () => Promise.reject(new Error('Event windowOpen did not fire within timeout of 4000ms'));
    // Collecting it is a walk and a dig; here it is enough to see the bot set out to collect a furnace.
    const collecting = [];
    bot.on('mining_progress', ({ type }) => collecting.push(type));
    bot.registry = registryFactory(rootSettings.minecraft_version);
    bot.version = rootSettings.minecraft_version;
    bot.pathfinder = { setMovements() {}, setGoal() {}, stop() {}, goto: () => Promise.reject(new Error('No path to the goal!')),
        getPathFromTo: function* () { yield { result: { status: 'noPath', path: [] } }; } };
    assert.equal(await smeltItem(bot, 'raw_iron', 1), false);
    assert.match(bot.output, /did not open/);
    assert.ok(collecting.includes('furnace'), `it set out to collect the furnace: ${bot.output}`);
});
