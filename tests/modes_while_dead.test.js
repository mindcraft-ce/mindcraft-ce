// SPDX-License-Identifier: CC0-1.0
// Modes answer the world the bot is in. A dead bot is in none: no mode starts an action until it has
// respawned.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import { initModes } from '../src/agent/modes.js';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';

// The modes read block names through mcdata.js, which loads its game data when a bot logs in. A bot
// pointed at a closed port never connects; telling it that it logged in loads the data all the same.
async function loadGameData() {
    setSettings({ ...rootSettings, host: '127.0.0.1', port: 1, auth: 'offline' });
    const mc = await import('../src/utils/mcdata.js');
    const bot = mc.initBot('GameData');
    bot.on('error', () => {});
    bot.emit('login');
    bot.end();
}

// A bot just killed by a heavy hit, in lava: self_preservation would say "I'm on fire!" or "I'm dying!"
// and start an action, were the bot alive.
function killedBot(t) {
    const bot = new EventEmitter();
    Object.assign(bot, {
        username: 'Bot', isAlive: false, health: 0, food: 20, output: '', interrupt_code: false,
        lastDamageTime: Date.now(), lastDamageTaken: 20,
        registry: minecraftData('1.21.6'), entity: { position: new Vec3(0, 64, 0) },
        game: { dimension: 'minecraft:overworld', gameMode: 'survival' }, entities: {}, players: {},
        inventory: { items: () => [], findInventoryItem: () => null },
        blockAt: position => ({ name: 'lava', position }),
        pathfinder: { goal: null },
        clearControlStates() {}, setControlState() {},
    });
    const started = [];
    const agent = {
        name: 'Bot', bot, shut_up: true, blocked_actions: [],
        prompter: { profile: {}, getInitModes: () => null },
        self_prompter: { isActive: () => false, stopLoop() {} },
        actions: {
            currentActionLabel: '', resume_func: null,
            runAction: async label => { started.push(label); return { message: 'done', interrupted: false }; },
        },
        isIdle: () => true,
        openChat() {},
        handleMessage() {},
    };
    initModes(agent);
    bot.modes.loadJson(Object.fromEntries(Object.keys(bot.modes.getJson()).map(name => [name, name === 'self_preservation'])));
    t.mock.method(console, 'log', () => {});
    return { bot, started };
}

test('no mode starts an action while the bot is dead', async t => {
    await loadGameData();
    const { bot, started } = killedBot(t);

    await bot.modes.update();
    bot.isAlive = true;           // respawning: alive again, but no health yet
    await bot.modes.update();

    assert.deepEqual(started, []);
    assert.equal(bot.modes.flushBehaviorLog(), '');
});

test('modes start again once the bot has respawned', async t => {
    await loadGameData();
    const { bot, started } = killedBot(t);

    bot.isAlive = true;
    bot.health = 20;
    await bot.modes.update();

    assert.deepEqual(started, ['mode:self_preservation']);
});
