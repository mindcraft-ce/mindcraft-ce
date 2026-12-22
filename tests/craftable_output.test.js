// SPDX-License-Identifier: CC0-1.0
// !craftable lists what the bot can craft in name order, headed with how many there are, so a long list reads
// as a summary first and the same inventory gives the same list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import { initBot, getItemId } from '../src/utils/mcdata.js';
import { executeCommand } from '../src/agent/commands/index.js';

// Loads the game data (a bot pointed at a closed port never connects; telling it that it logged in loads it all
// the same) and returns an agent whose bot can craft exactly these items, with no crafting table about.
function agentThatCrafts(names) {
    setSettings({ ...rootSettings, host: '127.0.0.1', port: 1, auth: 'offline' });
    const gameBot = initBot('GameData');
    gameBot.on('error', () => {});
    gameBot.emit('login');
    gameBot.end();
    const ids = new Set(names.map(getItemId));
    const bot = {
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => [] },
        findBlocks: () => [],
        blockAt: () => null,
        recipesFor: id => (ids.has(id) ? [{}] : []),
    };
    return { name: 'Bot', bot, blocked_actions: [], actions: { currentActionLabel: '' }, isIdle: () => true, prompter: { profile: {} } };
}

test('!craftable lists the items in name order, headed with the count', async () => {
    const reply = await executeCommand(agentThatCrafts(['spruce_wood', 'ladder', 'spruce_planks']), '!craftable');
    assert.match(reply, /CRAFTABLE_ITEMS \(3\):\n- ladder\n- spruce_planks\n- spruce_wood/);
});

test('!craftable says none when nothing can be crafted', async () => {
    const reply = await executeCommand(agentThatCrafts([]), '!craftable');
    assert.match(reply, /CRAFTABLE_ITEMS: none/);
});
