// Block and item names as a model writes them. A name with the game's `minecraft:` namespace is the same
// block or item as the bare name. A search for several blocks finds the ones the game knows and skips a
// name it doesn't; a search where no name is known says which names those were, rather than finding nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';

// mcdata.js loads its game data when a bot logs in. A bot pointed at a closed port never connects; telling
// it that it logged in loads the data all the same.
async function loadGameData() {
    setSettings({ ...rootSettings, host: '127.0.0.1', port: 1, auth: 'offline' });
    const mc = await import('../src/utils/mcdata.js');
    const bot = mc.initBot('GameData');
    bot.on('error', () => {});
    bot.emit('login');
    bot.end();
    return mc;
}

// A bot standing beside one oak log, whose block search matches by block id as mineflayer's does.
function botBesideALog(mc) {
    const log = { name: 'oak_log', type: mc.getBlockId('oak_log'), position: new Vec3(2, 64, 0) };
    const searches = [];
    const bot = {
        entity: { position: new Vec3(0.5, 64, 0.5) },
        findBlocks: ({ matching, count = 1 }) => {
            searches.push(matching);
            const ids = Array.isArray(matching) ? matching : [matching];
            return ids.includes(log.type) ? [log.position].slice(0, count) : [];
        },
        blockAt: position => (position.equals(log.position) ? log : null),
    };
    return { bot, searches };
}

test('a block or item name with the minecraft: namespace is the same as the bare name', async () => {
    const mc = await loadGameData();
    assert.equal(mc.getBlockId('minecraft:oak_log'), mc.getBlockId('oak_log'));
    assert.equal(mc.getItemId('minecraft:stick'), mc.getItemId('stick'));
    assert.notEqual(mc.getBlockId('oak_log'), null);
    assert.equal(mc.getBlockId('minecraft:no_such_block'), null);
});

test('a search for minecraft:oak_log finds the oak log', async () => {
    const mc = await loadGameData();
    const world = await import('../src/agent/library/world.js');
    const { bot } = botBesideALog(mc);
    assert.equal(world.getNearestBlock(bot, 'minecraft:oak_log', 16)?.name, 'oak_log');
});

test('a search for several blocks skips a name the game does not know', async () => {
    const mc = await loadGameData();
    const world = await import('../src/agent/library/world.js');
    const { bot, searches } = botBesideALog(mc);
    const found = world.getNearestBlocks(bot, ['no_such_log', 'oak_log', 'birch_log'], 16, 1);
    assert.deepEqual(found.map(b => b.name), ['oak_log']);
    assert.ok(searches[0].every(id => id !== null && id !== undefined), 'only known blocks are searched for');
});

test('a search where no name is known says which names those were', async () => {
    const mc = await loadGameData();
    const world = await import('../src/agent/library/world.js');
    const { bot, searches } = botBesideALog(mc);
    assert.throws(() => world.getNearestBlocks(bot, ['no_such_log', 'oak_wood_log'], 16, 1),
        /no_such_log, oak_wood_log/);
    assert.throws(() => world.getNearestBlock(bot, 'oak_wood_log', 16), /oak_wood_log/);
    assert.deepEqual(searches, [], 'nothing was searched for');
});

test('a search for no names at all finds nothing and does not complain', async () => {
    const mc = await loadGameData();
    const world = await import('../src/agent/library/world.js');
    const { bot } = botBesideALog(mc);
    assert.deepEqual(world.getNearestBlocks(bot, [], 16, 1), []);
});

test('legacy and native commands dispatch canonical collection and placement names', async t => {
    await loadGameData();
    const { executeCommand, getCommand } = await import('../src/agent/commands/index.js');
    const { executeTool } = await import('../src/agent/commands/tool_registry.js');
    const agent = { blocked_actions: [] };
    const names = [];
    for (const command of ['collectBlocks', 'placeHere']) {
        const action = getCommand('!' + command);
        const oldPerform = action.perform;
        t.after(() => { action.perform = oldPerform; });
        action.perform = (_agent, name) => {
            names.push(name);
            return true;
        };
        const args = command === 'collectBlocks' ? { type: 'minecraft:oak_log', num: 1 } : { type: 'minecraft:oak_log' };
        await executeTool(agent, command, args);
        await executeCommand(agent, command === 'collectBlocks'
            ? '!collectBlocks("minecraft:oak_log", 1)' : '!placeHere("minecraft:oak_log")');
    }
    assert.deepEqual(names, Array(4).fill('oak_log'));
});

test('coordinate placement uses the canonical name for inventory lookup', async () => {
    await loadGameData();
    const { placeBlock } = await import('../src/agent/library/skills.js');
    const inventoryLookups = [];
    const bot = {
        modes: { isOn: mode => mode === 'cheat' },
        restrict_to_inventory: true,
        inventory: { findInventoryItem: name => {
            inventoryLookups.push(name);
            return name === 'oak_log' ? {} : null;
        } },
        chat: () => {},
    };
    assert.equal(await placeBlock(bot, 'minecraft:oak_log', 0, 64, 0), true);
    assert.deepEqual(inventoryLookups, ['oak_log']);
});
