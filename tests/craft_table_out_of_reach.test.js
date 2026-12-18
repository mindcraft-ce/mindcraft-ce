// SPDX-License-Identifier: CC0-1.0
// craftRecipe walks to a crafting table that is out of reach before it crafts there. When it can't get to
// the table it says so and crafts nothing: a craft at a table out of reach only waits for a window that never
// opens.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import registryFactory from 'prismarine-registry';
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

const noPath = () => Object.assign(new Error('No path to the goal!'), { name: 'NoPath' });

/**
 * A bot carrying planks and a crafting table, with no table nearby, that finds no way to walk anywhere. The
 * only free spot for a table is one it can place a block on from where it stands, but just out of its reach
 * for using one.
 */
function strandedCrafter(mc) {
    const spot = new Vec3(4, 64, 3);
    const slots = [{ name: 'oak_planks', count: 8, type: mc.getItemId('oak_planks') },
        { name: 'crafting_table', count: 1, type: mc.getItemId('crafting_table') }];
    let tablePlaced = false;
    const crafted = [];
    const block = (name, position) => ({ name, type: mc.getBlockId(name), position, drops: name === 'air' ? [] : [1],
        diggable: name !== 'air', boundingBox: name === 'air' ? 'empty' : 'block' });
    const bot = {
        output: '', interrupt_code: false, version: rootSettings.minecraft_version,
        registry: registryFactory(rootSettings.minecraft_version),
        entity: { position: new Vec3(0.5, 64, 0.2), height: 1.8, width: 0.6 },
        inventory: { slots, items: () => slots, findInventoryItem: name => slots.find(s => s.name === name) ?? null },
        modes: { isOn: () => false, pause: () => {}, unpause: () => {} },
        game: { gameMode: 'survival' },
        recipesFor: (_id, _meta, _count, table) => (table ? [{ id: mc.getItemId('chest'), inShape: [] }] : []),
        craft: (...args) => { crafted.push(args); return Promise.resolve(); },
        findBlocks: ({ matching }) => {
            if (typeof matching === 'function') return [spot];
            return tablePlaced && [].concat(matching).includes(mc.getBlockId('crafting_table')) ? [spot] : [];
        },
        blockAt: position => {
            if (position.y < 64) return block('stone', position);
            if (tablePlaced && position.equals(spot)) return block('crafting_table', position);
            return block('air', position);
        },
        equip: async () => {},
        lookAt: async () => {},
        placeBlock: () => { tablePlaced = true; return Promise.resolve(); },
        pathfinder: {
            getPathFromTo: function* () { yield { result: { status: 'noPath', path: [] } }; },
            setMovements() {}, setGoal() {}, stop() {},
            goto: () => Promise.reject(noPath()),
        },
    };
    return { bot, crafted };
}

test('a crafting table it placed but can\'t get to is not crafted at', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const { bot, crafted } = strandedCrafter(mc);
    assert.equal(await craftRecipe(bot, 'chest', 1), false);
    assert.match(bot.output, /Placed crafting_table/);
    assert.match(bot.output, /Could not get to the crafting table to craft chest\./);
    assert.deepEqual(crafted, [], 'nothing was crafted at a table out of reach');
});
