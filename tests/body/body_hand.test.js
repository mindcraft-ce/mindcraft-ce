// The record of what the hand is busy with (src/agent/hand.js) is kept where the hand is used: in the body's
// pipelines over the item methods (src/agent/body/points.js), where the tick reflexes stand. A meal holds the hand
// to its end, one passed up holds nothing, and a use that a stopped action asks for is not taken for one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { Refusal, kernelOf } from '../../src/agent/framework/index.js';
import { ACTIVATE_ITEM, CONSUME, DEACTIVATE_ITEM } from '../../src/agent/body/points.js';
import { guardBotActions, withAction } from '../../src/agent/action_context.js';
import { itemInUse } from '../../src/agent/hand.js';
import { startTickPhase } from '../../src/utils/tick.js';
import { attach } from '../helpers/attach.js';
import { installReflexes } from '../helpers/tick_reflexes.js';

function handBot(overrides = {}) {
    const bot = new EventEmitter();
    const me = { id: 0, name: 'player', type: 'player', position: new Vec3(0, 64, 0), height: 1.8, yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) };
    let finish = null;
    const meal = name => () => { bot.sent.push(name); return new Promise(resolve => { finish = resolve; }); };
    Object.assign(bot, {
        username: 'Bot', health: 20, food: 14, entity: me, entities: { 0: me }, game: { gameMode: 'survival' },
        inventory: { slots: { 45: null }, items: () => [] },
        sent: [], usingHeldItem: false,
        setControlState() {}, getControlState: () => false, look: () => Promise.resolve(), lookAt: () => Promise.resolve(),
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
        activateItem(offHand) { this.usingHeldItem = true; this.sent.push(offHand ? 'use off hand' : 'use main hand'); },
        deactivateItem() { this.usingHeldItem = false; this.sent.push('let go'); },
        consume: meal('consume'),
        autoEat: { eat: meal('eat') },
        ...overrides,
    });
    startTickPhase(bot, 'early');
    startTickPhase(bot, 'late');
    return { bot, agent: installReflexes(bot), finish: () => finish(true) };
}

test('an item put to use is noted, and one let go of is not in the hand any more', () => {
    const { bot } = handBot();
    bot.activateItem(true);
    assert.equal(itemInUse(bot), 'shield');
    bot.deactivateItem();
    assert.equal(itemInUse(bot), null);
    bot.activateItem();
    assert.equal(itemInUse(bot), 'use');
    assert.deepEqual(bot.sent, ['use off hand', 'let go', 'use main hand']);
});

test('a bow drawn with the shield up lowers the shield first, and whoever watches the let-go is told', () => {
    const { bot } = handBot();
    const told = [];
    attach(bot, ctx => ctx.observe(DEACTIVATE_ITEM, ({ outcome }) => told.push(outcome)));
    bot.activateItem(true);
    bot.activateItem(false);
    assert.deepEqual(bot.sent, ['use off hand', 'let go', 'use main hand']);
    assert.deepEqual(told, ['done']);
});

test('a use another module refuses is not noted, and the raised shield stays up for it', async () => {
    const { bot } = handBot();
    let refuse = 'off';
    const refusal = () => new Refusal('not now', { code: 'test' });
    attach(bot, ctx => {
        ctx.intercept(ACTIVATE_ITEM, 'protect', (next, offHand) => { if (refuse === (offHand ? 'off' : 'main')) throw refusal(); return next(offHand); });
        ctx.intercept(CONSUME, 'protect', () => { throw refusal(); });
    });
    assert.throws(() => bot.activateItem(true), error => error.code === 'test');
    assert.equal(itemInUse(bot), null, 'a shield refused is not up');
    refuse = 'main';
    bot.activateItem(true);
    assert.throws(() => bot.activateItem(false), error => error.code === 'test');
    await assert.rejects(bot.consume(), error => error.code === 'test');
    assert.deepEqual(bot.sent, ['use off hand'], 'neither the bow nor the meal took it down');
    assert.equal(itemInUse(bot), 'shield');
});

test('a let-go that is refused, or quietly stopped, leaves the item in use, and no other use is sent meanwhile', async () => {
    for (const stop of [() => { throw new Refusal('not now', { code: 'test' }); }, () => undefined]) {
        const { bot } = handBot();
        let stopped = true;
        attach(bot, ctx => ctx.intercept(DEACTIVATE_ITEM, 'protect', next => (stopped ? stop() : next())));
        bot.activateItem(true);
        try { bot.deactivateItem(); } catch (error) { assert.equal(error.code, 'test'); }
        assert.equal(itemInUse(bot), 'shield', 'it is still up on the server');
        // the server would ignore a draw or a meal now
        assert.throws(() => bot.activateItem(false), Refusal);
        await assert.rejects(bot.consume(), Refusal);
        assert.equal(itemInUse(bot), 'shield');
        assert.deepEqual(bot.sent, ['use off hand']);
        stopped = false;
        bot.activateItem(false);
        assert.deepEqual(bot.sent, ['use off hand', 'let go', 'use main hand']);
        assert.equal(itemInUse(bot), 'use');
    }
});

test('a let-go that fails on its way out still leaves the hand free', () => {
    const { bot } = handBot({ deactivateItem() { this.usingHeldItem = false; throw new Error('the connection is gone'); } });
    bot.activateItem(true);
    assert.throws(() => bot.deactivateItem(), /connection is gone/);
    assert.equal(itemInUse(bot), null);
});

test('consume lowers a raised shield, and holds the hand to the end of the meal', async () => {
    const { bot, finish } = handBot();
    bot.activateItem(true);
    const meal = bot.consume();
    assert.deepEqual(bot.sent, ['use off hand', 'let go', 'consume']);
    assert.equal(itemInUse(bot), 'eat');
    finish();
    assert.equal(await meal, true);
    assert.equal(itemInUse(bot), null);
});

test('a use that a stopped action asks for is dropped, and is not taken for an item in use', () => {
    const { bot } = handBot();
    guardBotActions(bot); // at the first spawn, outside the pipelines
    const stopped = new AbortController();
    stopped.abort();
    withAction({ bot, signal: stopped.signal, deadline: Infinity }, () => bot.activateItem(true));
    assert.deepEqual(bot.sent, []);
    assert.equal(itemInUse(bot), null);
    bot.activateItem(true);
    assert.equal(itemInUse(bot), 'shield', 'with no action stopped it is');
});

test('auto-eat waits for fights and nearby hostiles, holding nothing, but still feeds a starving bot', async () => {
    const { bot, agent, finish } = handBot();
    bot.in_combat = true;
    assert.equal(await bot.autoEat.eat(), false, 'no meal in a fight');
    bot.in_combat = false;
    bot.entities[1] = { id: 1, name: 'zombie', type: 'hostile', metadata: {}, position: new Vec3(1, 64, 0) };
    assert.equal(await bot.autoEat.eat(), false, 'no meal with a hostile in reach');
    delete bot.entities[1];
    agent.actions = { currentActionLabel: 'action:attack' };
    assert.equal(await bot.autoEat.eat(), false, 'no meal during an attack');
    assert.deepEqual(bot.sent, []);
    // passed up while the shield is up, a meal neither takes the hand nor lets go of it
    bot.activateItem(true);
    assert.equal(await bot.autoEat.eat(), false);
    assert.equal(itemInUse(bot), 'shield');
    bot.deactivateItem();
    bot.sent.length = 0;

    const eats = async why => {
        const meal = bot.autoEat.eat();
        assert.equal(itemInUse(bot), 'eat', why);
        finish();
        assert.equal(await meal, true, why);
        assert.equal(itemInUse(bot), null);
    };
    bot.food = 5;
    bot.in_combat = true;
    await eats('a starving bot eats all the same');
    bot.food = 14;
    bot.in_combat = false;
    agent.actions.currentActionLabel = '';
    await eats('and any bot does once the fight is over');
    assert.deepEqual(bot.sent, ['eat', 'eat']);
});

test('taken off the agent half way out of a composter, the reflexes let go of the keys', () => {
    const keys = new Map();
    const { bot, agent } = handBot({
        setControlState: (key, down) => keys.set(key, down), getControlState: key => !!keys.get(key),
        blockAt: ({ x, y, z }) => (x === 0 && y === 64 && z === 0 ? { name: 'composter', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
    });
    bot.emit('physicsTick');
    assert.ok(keys.get('jump') && keys.get('forward'));
    kernelOf(agent).remove('tick_reflexes');
    assert.ok(!keys.get('jump') && !keys.get('forward'));
});

test('taken off the agent, the reflexes leave nothing on the bot', () => {
    const { bot, agent } = handBot();
    const phantom = { id: 7, name: 'phantom', type: 'hostile', position: new Vec3(0, 64.5, 0.5), height: 0.5 };
    let hits = 0;
    bot.attack = () => { hits++; };
    bot.entities[7] = phantom;
    bot.emit('physicsTick');
    assert.equal(hits, 1);
    kernelOf(agent).dispose();
    for (let i = 0; i < 11; i++) bot.emit('physicsTick');
    assert.equal(hits, 1);
    assert.equal(bot.listenerCount('entitySpawn'), 0);
    bot.activateItem(true);
    assert.equal(itemInUse(bot), 'use', 'nobody keeps the record: all there is to go by is mineflayer\'s flag');
});
