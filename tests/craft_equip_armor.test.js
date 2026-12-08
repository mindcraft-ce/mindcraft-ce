// SPDX-License-Identifier: CC0-1.0
// After crafting, craftRecipe puts on any armor the bot now has. It waits for that to finish before it
// reports, so the next action doesn't start while the bot is still dressing. Putting the armor on is extra:
// when it fails, the craft still succeeded, and craftRecipe says so.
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

/** A bot with planks that crafts sticks by hand. `equipAll` is how its armor manager puts armor on. */
function stickCrafter(mc, equipAll) {
    const planks = mc.getItemId('oak_planks');
    // Slots 0 to 8 are the crafting grid and the armor; what the bot carries starts at 9.
    const slots = [...Array(9).fill(null), { name: 'oak_planks', count: 4, type: planks }];
    const recipe = { result: { id: mc.getItemId('stick'), count: 4 }, inShape: [[{ id: planks, count: 1 }], [{ id: planks, count: 1 }]] };
    const events = [];
    const bot = {
        output: '', interrupt_code: false,
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { slots, items: () => slots.filter(Boolean) },
        recipesFor: (_id, _meta, _count, table) => (table ? [] : [recipe]),
        craft: async () => { events.push('craft'); },
        armorManager: { equipAll: async () => { events.push('equip started'); await equipAll(); events.push('equip done'); } },
    };
    return { bot, events };
}

test('craftRecipe waits for its armor to go on before it returns', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const { bot, events } = stickCrafter(mc, () => new Promise(resolve => setTimeout(resolve, 20)));
    assert.equal(await craftRecipe(bot, 'stick', 1), true);
    events.push('returned');
    assert.deepEqual(events, ['craft', 'equip started', 'equip done', 'returned']);
});

test('armor that fails to go on does not fail the craft', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const { bot, events } = stickCrafter(mc, async () => { throw new Error('slot busy'); });
    assert.equal(await craftRecipe(bot, 'stick', 1), true);
    assert.deepEqual(events, ['craft', 'equip started']);
    assert.match(bot.output, /Successfully crafted stick/);
    assert.match(bot.output, /Could not put on armor: slot busy/);
});
