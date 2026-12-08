// SPDX-License-Identifier: CC0-1.0
// An item can have several recipes, and the bot may hold enough for some of them more times than others.
// craftRecipe is asked to craft a recipe a number of times, so it picks the recipe it can make that many
// times: the first that reaches the number asked, or else the one that comes closest.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';

// craftRecipe reads recipes from mcdata.js, which loads its game data when a bot logs in. A bot pointed at
// a closed port never connects; telling it that it logged in loads the data all the same.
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
 * A bot carrying `items` that crafts sticks by hand. Its recipe book lists the bamboo recipe (two bamboo
 * for one stick) before the planks recipe (two planks for four sticks), as the game may.
 */
function stickCrafter(mc, items) {
    const id = name => mc.getItemId(name);
    // Slots 0 to 8 are the crafting grid and the armor; what the bot carries starts at 9.
    const slots = [...Array(9).fill(null), ...Object.entries(items).map(([name, count]) => ({ name, count, type: id(name) }))];
    const bamboo = { name: 'bamboo', result: { id: id('stick'), count: 1 }, inShape: [[{ id: id('bamboo'), count: 1 }], [{ id: id('bamboo'), count: 1 }]] };
    const planks = { name: 'planks', result: { id: id('stick'), count: 4 }, inShape: [[{ id: id('oak_planks'), count: 1 }], [{ id: id('oak_planks'), count: 1 }]] };
    const crafted = [];
    const bot = {
        output: '', interrupt_code: false,
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { slots, items: () => slots.filter(Boolean) },
        // Like mineflayer's, the list holds the recipes the bot can make at least once.
        recipesFor: (_id, _meta, _count, table) => (table ? [] : [bamboo, planks].filter(r =>
            Object.entries(mc.ingredientsFromPrismarineRecipe(r)).every(([name, n]) => (items[name] ?? 0) >= n))),
        craft: async (recipe, count) => { crafted.push([recipe.name, count]); },
        armorManager: { equipAll: async () => {} },
    };
    return { bot, crafted };
}

test('asked to craft sticks twice, craftRecipe uses the recipe it can make twice', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const { bot, crafted } = stickCrafter(mc, { bamboo: 2, oak_planks: 4 });
    assert.equal(await craftRecipe(bot, 'stick', 2), true);
    assert.deepEqual(crafted, [['planks', 2]]);
});

test('when no recipe reaches the number asked, craftRecipe uses the one that comes closest', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const { bot, crafted } = stickCrafter(mc, { bamboo: 2, oak_planks: 4 });
    assert.equal(await craftRecipe(bot, 'stick', 3), true);
    assert.deepEqual(crafted, [['planks', 2]]);
    assert.match(bot.output, /Not enough oak_planks to craft 3, crafted 2\./);
});

test('the first recipe is kept when it can be made as many times as asked', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const { bot, crafted } = stickCrafter(mc, { bamboo: 4, oak_planks: 4 });
    assert.equal(await craftRecipe(bot, 'stick', 2), true);
    assert.deepEqual(crafted, [['bamboo', 2]]);
});
