// SPDX-License-Identifier: CC0-1.0
// A craft that is stopped part way reports what it really made and returns false, not the number it planned
// and success.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import PrismarineRecipe from 'prismarine-recipe';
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
 * A bot carrying `items` that crafts by hand from the game's own recipes, and is stopped once it has made
 * `stopAfter` crafts. With `oneAtATime` it crafts one at a time with a resync in between, as on a real server.
 */
function stoppedCrafter(mc, items, { stopAfter, oneAtATime = false }) {
    const { Recipe } = PrismarineRecipe(rootSettings.minecraft_version);
    const counts = { ...items };
    const count = itemId => counts[mc.getItemName(itemId)] ?? 0;
    let crafts = 0;
    const bot = {
        output: '', interrupt_code: false,
        entity: { position: new Vec3(0, 64, 0) },
        get inventory() {
            const slots = [...Array(9).fill(null), ...Object.entries(counts).filter(([, n]) => n > 0)
                .map(([name, n]) => ({ name, count: n, type: mc.getItemId(name) }))];
            return { slots, items: () => slots.filter(Boolean) };
        },
        recipesFor: (itemId, meta, _count, table) => Recipe.find(itemId, meta).filter(recipe =>
            (!recipe.requiresTable || table) && recipe.delta.every(d => count(d.id) + d.count >= 0)),
        // Like mineflayer's, a craft of several goes on to the end once started.
        craft: (recipe, times) => {
            for (let i = 0; i < times; i++) {
                for (const d of recipe.delta) counts[mc.getItemName(d.id)] = count(d.id) + d.count;
                if (++crafts >= stopAfter) bot.interrupt_code = true;
            }
            return Promise.resolve();
        },
        armorManager: { equipAll: async () => {} },
    };
    if (oneAtATime) bot._syncWindow = async () => {};
    return { bot, counts };
}

test('stopped after two of four crafts, craftRecipe says two were made and returns false', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const { bot, counts } = stoppedCrafter(mc, { oak_planks: 8 }, { stopAfter: 2, oneAtATime: true });
    assert.equal(await craftRecipe(bot, 'stick', 4), false);
    assert.equal(counts.stick, 8);
    assert.doesNotMatch(bot.output, /Successfully crafted/);
    assert.match(bot.output, /Crafting stick was stopped after 2 of 4 crafts\. You now have 8 stick\./);
});

test('stopped between recipes, craftRecipe does not go on to the next one or claim it', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    // Two sticks' worth from oak and one from birch: stopped once the oak is done.
    const { bot, counts } = stoppedCrafter(mc, { oak_planks: 4, birch_planks: 2 }, { stopAfter: 2 });
    assert.equal(await craftRecipe(bot, 'stick', 3), false);
    assert.equal(counts.birch_planks, 2, 'the birch planks were not used');
    assert.match(bot.output, /stopped after 2 of 3 crafts\. You now have 8 stick\./);
});
