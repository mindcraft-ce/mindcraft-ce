// A craft needs room for what it makes. With none, craftRecipe says so and uses nothing up. Room is an empty slot,
// one the ingredients leave empty, or stacks of the same item that aren't full. The crafts are mineflayer's own,
// which throws what doesn't fit on the ground.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import Vec3 from 'vec3';
import registryFactory from 'prismarine-registry';
import itemFactory from 'prismarine-item';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import { GAME_VERSION } from './helpers/game_version.js';

const require = createRequire(import.meta.url);

// craftRecipe reads recipes from mcdata.js, which loads its game data when a bot logs in. A bot pointed at
// a closed port never connects; telling it that it logged in loads the data all the same.
setSettings({ ...rootSettings, minecraft_version: GAME_VERSION, host: '127.0.0.1', port: 1, auth: 'offline' });
const mc = await import('../src/utils/mcdata.js');
const gameData = mc.initBot('GameData');
gameData.on('error', () => {});
gameData.emit('login');
gameData.end();
const { craftRecipe } = await import('../src/agent/library/skills.js');

/**
 * A bot with mineflayer's inventory and crafting, on a server that agrees to every click. Its 36 slots hold
 * `stacks` ([name, count] each) and swords in the rest. `thrown` lists what it threw on the ground.
 */
function crafter(...stacks) {
    const registry = registryFactory(GAME_VERSION);
    const Item = itemFactory(registry);
    const bot = Object.assign(new EventEmitter(), {
        registry, version: GAME_VERSION, supportFeature: feature => registry.supportFeature(feature),
        QUICK_BAR_START: 36, output: '', interrupt_code: false,
        entity: { position: new Vec3(0, 64, 0) },
        armorManager: { equipAll: async () => {} },
        findBlocks: () => [], blockAt: () => null,
    });
    const thrown = [];
    // A click outside the window throws what is on the cursor. One of mode 5 there asks for the window's contents.
    bot._client = Object.assign(new EventEmitter(), { write(packet, { windowId, slot, mode }) {
        if (packet === 'window_click' && slot === -999 && mode === 5) setImmediate(() => bot.emit(`setWindowItems:${windowId}`));
    } });
    require('mineflayer/lib/plugins/inventory.js')(bot, {});
    require('mineflayer/lib/plugins/craft.js')(bot);
    const { inventory } = bot;
    const click = inventory.acceptClick.bind(inventory);
    inventory.acceptClick = details => {
        if (details.slot === -999 && inventory.selectedItem) thrown.push(inventory.selectedItem.name);
        return click(details);
    };
    for (let i = 0; i < 36; i++) {
        const [name, count] = stacks[i] ?? ['wooden_sword', 1];
        inventory.updateSlot(inventory.inventoryStart + i, new Item(mc.getItemId(name), count));
    }
    return { bot, thrown, count: name => inventory.count(mc.getItemId(name)) };
}

test('with no room for what it makes, a craft is not made, and the bot says why', async () => {
    const { bot, thrown, count } = crafter(['oak_log', 2]);
    assert.equal(await craftRecipe(bot, 'oak_planks', 1), false, bot.output);
    assert.match(bot.output, /Crafting oak_planks failed: there is no room in the inventory/);
    assert.equal(count('oak_log'), 2);
    assert.deepEqual(thrown, []);
});

test('the slot the ingredients leave empty is room', async () => {
    const { bot, thrown, count } = crafter(['oak_log', 1]);
    assert.equal(await craftRecipe(bot, 'oak_planks', 1), true, bot.output);
    assert.equal(count('oak_planks'), 4);
    assert.deepEqual(thrown, []);
});

test('so is the slot left empty when the rest of an ingredient goes into its other stacks', async () => {
    const { bot, thrown, count } = crafter(['oak_log', 64], ['oak_log', 1]);
    assert.equal(await craftRecipe(bot, 'oak_planks', 1), true, bot.output);
    assert.equal(count('oak_log'), 64);
    assert.equal(count('oak_planks'), 4);
    assert.deepEqual(thrown, []);
});

test('stacks of the same item are room for as many as they still take', async () => {
    const { bot, thrown, count } = crafter(['oak_log', 5], ['oak_planks', 58]);
    assert.equal(await craftRecipe(bot, 'oak_planks', 3), false, bot.output);
    assert.equal(count('oak_planks'), 62, 'one craft fits, the second has room for two of its four');
    assert.equal(count('oak_log'), 4);
    assert.match(bot.output, /no room in the inventory.*You have 62 oak_planks/);
    assert.deepEqual(thrown, []);
});

test('with no room for a crafting table of its own, the bot says that too', async () => {
    const { bot, thrown, count } = crafter(['oak_planks', 20]);
    assert.equal(await craftRecipe(bot, 'chest', 1), false, bot.output);
    assert.match(bot.output, /no room in the inventory for a crafting table/);
    assert.equal(count('oak_planks'), 20);
    assert.deepEqual(thrown, []);
});
