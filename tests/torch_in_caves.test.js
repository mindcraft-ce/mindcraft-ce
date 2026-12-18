// SPDX-License-Identifier: CC0-1.0
// The torch-placing rule lights dark places where the bot stands in air, and a cave's air is cave_air, not
// air. Asked only about air, the bot never put a torch down in a cave.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import * as world from '../src/agent/library/world.js';

// The search for torches nearby reads block ids from mcdata.js, which loads its game data when a bot logs in.
// A bot pointed at a closed port never connects; telling it that it logged in loads the data all the same.
async function loadGameData() {
    setSettings({ ...rootSettings, host: '127.0.0.1', port: 1, auth: 'offline' });
    const mc = await import('../src/utils/mcdata.js');
    const bot = mc.initBot('GameData');
    bot.on('error', () => {});
    bot.emit('login');
    bot.end();
}

// A bot carrying torches, with no torch in sight, standing in `feet` on stone.
function botStandingIn(feet) {
    return {
        interrupt_code: false, modes: { isOn: () => true },
        entity: { position: new Vec3(1.5, 20, 2.5) },
        inventory: { findInventoryItem: name => (name === 'torch' ? { name: 'torch' } : null) },
        blockAt: pos => ({ name: pos.y < 20 ? 'stone' : feet, position: pos }),
        findBlocks: () => [],
    };
}

test('a torch is wanted in a cave, where the bot stands in cave_air', async () => {
    await loadGameData();
    assert.equal(world.shouldPlaceTorch(botStandingIn('cave_air')), true);
    assert.equal(world.shouldPlaceTorch(botStandingIn('air')), true);
});

test('no torch is wanted where the bot stands in water or a plant', async () => {
    await loadGameData();
    assert.equal(world.shouldPlaceTorch(botStandingIn('water')), false);
    assert.equal(world.shouldPlaceTorch(botStandingIn('short_grass')), false);
});
