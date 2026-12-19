// SPDX-License-Identifier: CC0-1.0
// smeltItem places the furnace it carries when no furnace is near. When there is no free spot for the
// furnace it must say so and smelt nothing; it used to read the missing spot's coordinates and crash. When
// the furnace it just placed can't be found it must say that, not report having no furnace at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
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
 * A bot carrying ore and a furnace, with no furnace nearby. `freeSpot` is where a furnace could go (or null
 * for nowhere). The furnace is placed with /setblock, so it never appears in the world afterwards.
 */
function furnaceSmith(mc, { freeSpot }) {
    const slots = [{ name: 'raw_iron', count: 4, type: mc.getItemId('raw_iron') },
        { name: 'furnace', count: 1, type: mc.getItemId('furnace') }];
    const commands = [];
    const air = position => ({ name: 'air', position, drops: [], diggable: false });
    const ground = position => ({ name: 'stone', position, drops: [1], diggable: true });
    const bot = {
        output: '', interrupt_code: false,
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { slots, items: () => slots, findInventoryItem: () => null },
        modes: { isOn: () => true, pause: () => {} },
        game: { gameMode: 'survival' },
        chat: message => commands.push(message),
        // The free space search passes a block predicate; a search for a furnace passes block ids.
        findBlocks: ({ matching }) => (typeof matching === 'function' && freeSpot ? [freeSpot] : []),
        blockAt: position => (freeSpot && position.y < freeSpot.y ? ground(position) : air(position)),
    };
    return { bot, commands };
}

test('with no free spot for its furnace, smeltItem says so and smelts nothing', async () => {
    const mc = await loadGameData();
    const { smeltItem } = await import('../src/agent/library/skills.js');
    const { bot, commands } = furnaceSmith(mc, { freeSpot: null });
    assert.equal(await smeltItem(bot, 'raw_iron', 1), false);
    assert.match(bot.output, /Could not find a free space to place a furnace for raw_iron\./);
    assert.deepEqual(commands, [], 'no furnace was placed');
});

test('when its just-placed furnace can\'t be found, smeltItem says that instead of having no furnace', async () => {
    const mc = await loadGameData();
    const { smeltItem } = await import('../src/agent/library/skills.js');
    const { bot, commands } = furnaceSmith(mc, { freeSpot: new Vec3(2, 64, 0) });
    assert.equal(await smeltItem(bot, 'raw_iron', 1), false);
    assert.match(bot.output, /Could not find the furnace placed for raw_iron\./);
    assert.doesNotMatch(bot.output, /you have no furnace/);
    assert.match(bot.output, /Used \/setblock to place furnace at \(2, 64, 0\)\./);
    assert.equal(commands.length, 1, 'the furnace was placed once and no smelting command ran');
});
