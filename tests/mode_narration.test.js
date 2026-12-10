// What modes say in game chat while a reflex keeps firing: every line goes in the behavior log, but chat
// gets few enough of them that the server doesn't kick the bot for spam.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import { initModes } from '../src/agent/modes.js';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';

const tick = () => new Promise(resolve => setImmediate(resolve));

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

// A bot standing in lava with no water bucket: self_preservation says "I'm on fire!" on every update.
// Its action finishes at once, so the mode fires again on the next update.
function burningBot(t) {
    const bot = new EventEmitter();
    Object.assign(bot, {
        username: 'Bot', health: 20, food: 20, output: '', interrupt_code: false,
        registry: minecraftData('1.21.6'), entity: { position: new Vec3(0, 64, 0) },
        game: { dimension: 'minecraft:overworld', gameMode: 'survival' }, entities: {}, players: {},
        inventory: { items: () => [], findInventoryItem: () => null },
        blockAt: position => ({ name: 'lava', position }),
        pathfinder: { goal: null },
        clearControlStates() {}, setControlState() {},
    });
    const chat = [];
    const agent = {
        name: 'Bot', bot, shut_up: false, blocked_actions: [],
        prompter: { profile: {}, getInitModes: () => null },
        self_prompter: { isActive: () => false, stopLoop() {} },
        actions: { currentActionLabel: '', resume_func: null, runAction: async () => ({ message: 'done', interrupted: false }) },
        isIdle: () => true,
        openChat: message => chat.push(message),
        handleMessage() {},
    };
    initModes(agent);
    bot.modes.loadJson(Object.fromEntries(Object.keys(bot.modes.getJson()).map(name => [name, name === 'self_preservation'])));
    t.mock.method(console, 'log', () => {});
    return { agent, bot, chat };
}

async function updateEvery(t, bot, ms, times) {
    for (let i = 0; i < times; i++) {
        await bot.modes.update();
        await tick();
        t.mock.timers.tick(ms);
    }
}

test('a reflex that fires on every update says its line in chat once, and logs it every time', async t => {
    await loadGameData();
    setSettings({ ...rootSettings, narrate_behavior: true });
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const { bot, chat } = burningBot(t);

    await updateEvery(t, bot, 300, 25);  // 7.5 seconds of mode updates

    assert.deepEqual(chat, ["I'm on fire!"]);
    assert.equal(bot.modes.flushBehaviorLog().split('\n').filter(line => line === "I'm on fire!").length, 25);

    t.mock.timers.tick(30000);           // the same line is said again after a while
    await updateEvery(t, bot, 300, 1);
    assert.deepEqual(chat, ["I'm on fire!", "I'm on fire!"]);
});

test('lines said close together reach chat at most once every two seconds', async t => {
    await loadGameData();
    setSettings({ ...rootSettings, narrate_behavior: true });
    t.mock.timers.enable({ apis: ['Date'], now: 2_000_000 });
    const { bot, chat } = burningBot(t);

    await updateEvery(t, bot, 300, 1);
    bot.blockAt = () => ({ name: 'air' });
    bot.health = 3;
    bot.lastDamageTime = Date.now();
    bot.lastDamageTaken = 2;
    await updateEvery(t, bot, 300, 1);   // "I'm dying!" 300 ms later is logged, not said
    assert.deepEqual(chat, ["I'm on fire!"]);
    assert.match(bot.modes.flushBehaviorLog(), /I'm dying!/);

    t.mock.timers.tick(2000);
    bot.lastDamageTime = Date.now();
    await updateEvery(t, bot, 300, 1);
    assert.deepEqual(chat, ["I'm on fire!", "I'm dying!"]);

    t.mock.timers.tick(2000);
    bot.blockAt = () => ({ name: 'fire' });
    await updateEvery(t, bot, 300, 1);
    assert.deepEqual(chat, ["I'm on fire!", "I'm dying!"], 'switching lines does not reset the repeat limit');
});
