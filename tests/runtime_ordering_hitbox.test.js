// Tick phase ordering with real mineflayer plugin injection, the Paper hitbox, and deferred reflex wrappers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import { onTick, startTickPhase } from '../src/utils/tick.js';
import { installReflexes } from './helpers/tick_reflexes.js';

function closeBot(bot) {
    try { bot.end(); } catch (err) { /* already closed */ }
    // minecraft-protocol schedules a 30s socket-destroy timer on end; clear it for a prompt test exit.
    if (bot?._client?.closeTimer) clearTimeout(bot._client.closeTimer);
    try { bot?._client?.socket?.destroy(); } catch (err) { /* already closed */ }
    try { bot?.emit('end', 'test cleanup'); } catch (err) { /* no listeners */ }
}

test('initBot registers early before plugins and starts the late phase after inject_allowed', async t => {
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});
    setSettings({ ...rootSettings, host: '127.0.0.1', port: 1, auth: 'offline' });
    const mc = await import('../src/utils/mcdata.js');
    const bot = mc.initBot('TickOrderTest');
    bot.on('error', () => {});
    t.after(() => closeBot(bot));

    const order = [];
    assert.doesNotThrow(() => onTick(bot, 'early-probe', () => order.push('early'), { phase: 'early' }));
    // Late handlers registered before plugin injection are kept, and must not throw then.
    assert.doesNotThrow(() => onTick(bot, 'late-probe', () => order.push('late')));
    assert.equal(bot.tick_phases?.late ?? false, false, 'late listener is not attached before inject_allowed');
    bot.emit('physicsTick');
    assert.deepEqual(order, ['early'], 'only the early listener exists before plugin injection');

    // This plugin is injected with the other plugins on inject_allowed. The late phase must attach after it.
    bot.loadPlugin(b => b.on('physicsTick', () => order.push('plugin')));
    for (let i = 0; i < 100 && !bot.tick_phases?.late; i++)
        await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(bot.tick_phases?.late, true, 'inject_allowed starts the late phase');
    order.length = 0;
    bot.emit('physicsTick');
    assert.deepEqual(order, ['early', 'plugin', 'late']);
});

test('matchServerHitbox matches Paper single-precision player dimensions', async () => {
    const { matchServerHitbox } = await import('../src/utils/mcdata.js');
    const bot = { physics: { playerHalfWidth: 0.3, playerHeight: 1.8 } };
    matchServerHitbox(bot);
    assert.equal(bot.physics.playerHalfWidth, Math.fround(0.6) / 2);
    assert.equal(bot.physics.playerHeight, Math.fround(1.8));
    assert.doesNotThrow(() => matchServerHitbox({}));
});

test('initBot applies the server hitbox on login once physics is injected', async t => {
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});
    setSettings({ ...rootSettings, host: '127.0.0.1', port: 1, auth: 'offline' });
    const mc = await import('../src/utils/mcdata.js');
    const bot = mc.initBot('HitboxLoginTest');
    bot.on('error', () => {});
    t.after(() => closeBot(bot));
    for (let i = 0; i < 100 && !bot.physics; i++)
        await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(bot.physics, 'physics plugin injected');
    bot.physics.playerHalfWidth = 0.3;
    bot.physics.playerHeight = 1.8;
    bot.emit('login');
    assert.equal(bot.physics.playerHalfWidth, Math.fround(0.6) / 2);
    assert.equal(bot.physics.playerHeight, Math.fround(1.8));
});

test('the hand\'s pipelines wait for inject_allowed when item methods are not present yet', () => {
    const bot = new EventEmitter();
    startTickPhase(bot, 'early');
    startTickPhase(bot, 'late');
    installReflexes(bot);
    assert.equal(bot.activateItem, undefined, 'nothing to wrap before inventory plugin injection');

    const calls = [];
    bot.activateItem = offHand => calls.push(['activate', !!offHand]);
    bot.deactivateItem = () => calls.push(['deactivate']);
    bot.consume = async () => { calls.push(['consume']); return true; };
    bot.emit('inject_allowed');

    assert.equal(typeof bot.activateItem, 'function');
    bot.activateItem(true);
    bot.activateItem(false);
    assert.deepEqual(calls.slice(0, 3), [['activate', true], ['deactivate'], ['activate', false]]);
});

test('the pipeline put on consume at inject_allowed still runs the meal', async () => {
    const bot = new EventEmitter();
    startTickPhase(bot, 'early');
    startTickPhase(bot, 'late');
    installReflexes(bot);
    let consumed = 0;
    bot.activateItem = () => {};
    bot.deactivateItem = () => {};
    bot.consume = async () => { consumed++; return true; };
    bot.emit('inject_allowed');
    assert.equal(await bot.consume(), true);
    assert.equal(consumed, 1);
});

test('the auto-eat plugin\'s meals go through their pipeline from inject_allowed on', async () => {
    const bot = new EventEmitter();
    startTickPhase(bot, 'early');
    startTickPhase(bot, 'late');
    installReflexes(bot);
    let meals = 0;
    bot.autoEat = { eat: () => { meals++; return Promise.resolve(true); } };
    bot.emit('inject_allowed');
    Object.assign(bot, { food: 14, in_combat: true, entity: { position: { x: 0, y: 64, z: 0 } }, entities: {} });
    assert.equal(await bot.autoEat.eat(), false, 'no meal in a fight');
    assert.equal(meals, 0);
    bot.food = 5;
    assert.equal(await bot.autoEat.eat(), true, 'but for a starving bot');
    assert.equal(meals, 1);
});
