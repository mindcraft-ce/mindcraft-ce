// The shield reflex raises the shield in the off hand while a mob takes aim at the bot, but never while the
// hand is busy with another use: a meal or a bow's draw. The server takes one use at a time, so a raise in the
// middle of one is lost, and the reflex would go on thinking the shield was up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { startTickPhase } from '../src/utils/tick.js';
import { installReflexes } from './helpers/tick_reflexes.js';

// A bot with a shield in the off hand and an archer, a skeleton unless another is named, drawing on it 10 blocks off.
function shieldBot(name = 'skeleton') {
    const me = { id: 0, name: 'player', type: 'player', position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) };
    const archer = { id: 7, name, type: 'hostile', height: 1.99, position: new Vec3(10, 64, 0), metadata: { 8: 1 } };
    const bot = new EventEmitter();
    Object.assign(bot, {
        username: 'Bot', health: 20, entity: me, entities: { 0: me, 7: archer }, game: { gameMode: 'survival' },
        inventory: { slots: { 45: { name: 'shield' } }, items: () => [] },
        uses: [], controls: new Map(), usingHeldItem: false,
        setControlState(key, value) { this.controls.set(key, value); },
        getControlState(key) { return !!this.controls.get(key); },
        look() { return Promise.resolve(); },
        lookAt() { return Promise.resolve(); },
        activateItem(offHand) { this.usingHeldItem = true; this.uses.push(offHand ? 'shield' : 'main'); },
        deactivateItem() { this.usingHeldItem = false; this.uses.push('release'); },
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
    });
    startTickPhase(bot, 'early');
    startTickPhase(bot, 'late');
    return bot;
}

const ticks = (bot, n) => { for (let i = 0; i < n; i++) bot.emit('physicsTick'); };

test('the shield goes up for the drawn bow of every skeleton that carries one', () => {
    for (const name of ['skeleton', 'stray', 'bogged', 'parched']) {
        const bot = shieldBot(name);
        installReflexes(bot);
        ticks(bot, 4);
        assert.deepEqual(bot.uses, ['shield'], name);
    }
});

test('the shield stays down for the whole of a meal the auto-eat started', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const bot = shieldBot();
    // mineflayer-auto-eat starts a meal by pressing the button itself, then waits for the server to say it is eaten
    let eaten;
    bot.autoEat = {
        async eat() {
            bot.deactivateItem();
            bot.activateItem(false);
            await new Promise(resolve => { eaten = resolve; });
        },
    };
    installReflexes(bot);
    const meal = bot.autoEat.eat();
    bot.uses.length = 0;
    // a meal takes 1.6 s. Late in it, another entity's status packet drops mineflayer's flag
    t.mock.timers.tick(1550);
    bot.usingHeldItem = false;
    ticks(bot, 4);
    assert.deepEqual(bot.uses, [], 'no shield raised mid-meal');
    eaten();
    await meal;
    ticks(bot, 4);
    assert.deepEqual(bot.uses, ['shield'], 'raised once the meal is done');
});

test('the shield stays down while a meal is eaten through consume()', async () => {
    const bot = shieldBot();
    let eaten;
    bot.consume = () => new Promise(resolve => { eaten = resolve; });
    installReflexes(bot);
    const meal = bot.consume();
    ticks(bot, 4);
    assert.deepEqual(bot.uses, []);
    eaten();
    await meal;
    ticks(bot, 4);
    assert.deepEqual(bot.uses, ['shield']);
});
