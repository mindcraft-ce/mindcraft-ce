// SPDX-License-Identifier: CC0-1.0
// A window open that fails before its window arrives may still get that window a moment later, and the late
// window is closed again. Only that window: not the next one the bot opens on purpose, and nothing at all when
// the open failed after its window had come (a craft click refused at an open table).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Vec3 from 'vec3';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import { opening } from '../src/agent/library/windows.js';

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

// A bot that records the windows it closes. `windowArrives(name)` is the server opening a window.
function windowBot() {
    const bot = new EventEmitter();
    bot.interrupt_code = false;
    bot.closed = [];
    bot.closeWindow = window => { bot.closed.push(window.name); };
    bot.windowArrives = name => { const window = { name }; bot.emit('windowOpen', window); return window; };
    return bot;
}

const noWindow = () => Promise.reject(new Error('Event windowOpen did not fire within timeout of 4000ms'));

test('a window that turns up after its open gave up waiting is closed', async () => {
    const bot = windowBot();
    await assert.rejects(opening(bot, noWindow));
    bot.windowArrives('furnace');
    assert.deepEqual(bot.closed, ['furnace']);
});

test('a window another open is waiting for is left to that open', async () => {
    const bot = windowBot();
    await assert.rejects(opening(bot, noWindow));
    const chest = await opening(bot, () => Promise.resolve(bot.windowArrives('chest')));
    assert.equal(chest.name, 'chest');
    assert.deepEqual(bot.closed, [], 'the chest the second open asked for stays open');
    // Nor is a window after that one closed: the late closer stood down for good.
    bot.windowArrives('furnace');
    assert.deepEqual(bot.closed, []);
});

test('a window that turns up more than a few seconds later is not taken for the late one', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const bot = windowBot();
    await assert.rejects(opening(bot, noWindow));
    t.mock.timers.tick(3001);
    bot.windowArrives('chest');
    assert.deepEqual(bot.closed, []);
    assert.equal(bot.listenerCount('windowOpen'), 0, 'nothing is left listening');
});

test('a craft whose click failed at an open table leaves the next window open', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const bot = windowBot();
    const stick = { name: 'planks', result: { id: mc.getItemId('stick'), count: 4 },
        inShape: [[{ id: mc.getItemId('oak_planks'), count: 1 }], [{ id: mc.getItemId('oak_planks'), count: 1 }]] };
    const slots = [...Array(9).fill(null), { name: 'oak_planks', count: 4, type: mc.getItemId('oak_planks') }];
    Object.assign(bot, {
        output: '', entity: { position: new Vec3(0, 64, 0) },
        inventory: { slots, items: () => slots.filter(Boolean) },
        recipesFor: (_id, _meta, _count, table) => (table ? [] : [stick]),
        // Crafting one at a time, with a resync in between, as on a real server.
        _syncWindow: async () => {},
        // The window opens, and then the server refuses the click.
        craft: () => { bot.windowArrives('crafting'); return Promise.reject(new Error('the server refused the click')); },
        armorManager: { equipAll: async () => {} },
    });
    assert.equal(await craftRecipe(bot, 'stick', 1), false);
    bot.closed.length = 0;
    bot.windowArrives('chest');
    assert.deepEqual(bot.closed, [], 'the chest opened next was left open');
});
