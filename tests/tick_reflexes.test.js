import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { startTickPhase, onTick } from '../src/utils/tick.js';
import { installReflexes } from './helpers/tick_reflexes.js';
import { guardBotActions } from '../src/agent/action_context.js';
import { WORLD_QUERIES } from '../src/agent/library/world_queries.js';
import { answer } from './helpers/slots.js';

function reflexBot(overrides = {}) {
    const bot = new EventEmitter();
    Object.assign(bot, {
        username: 'Bot', health: 20, food: 20, output: '', interrupt_code: false,
        entity: { position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
        entities: {}, registry: undefined, game: { gameMode: 'survival' },
        inventory: { slots: { 45: null }, items: () => [] },
        actions: [], consumed: 0, controls: new Map(),
        setControlState(key, value) { this.controls.set(key, value); },
        getControlState(key) { return !!this.controls.get(key); },
        look() { return Promise.resolve(); },
        lookAt() { return Promise.resolve(); },
        attack(entity) { this.attacks = [...(this.attacks ?? []), entity]; },
        activateItem(offHand) { this.actions.push(['activate', !!offHand]); },
        deactivateItem() { this.actions.push(['deactivate']); },
        async consume() { await Promise.resolve(); this.consumed++; return true; },
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
        ...overrides,
    });
    return bot;
}

test('early tick handlers run before plugins and late handlers after them', () => {
    const bot = new EventEmitter();
    const order = [];
    startTickPhase(bot, 'early');
    onTick(bot, 'early', () => order.push('early'), { phase: 'early' });
    bot.on('physicsTick', () => order.push('plugin'));
    startTickPhase(bot, 'late');
    onTick(bot, 'late', () => order.push('late'));
    bot.emit('physicsTick');
    assert.deepEqual(order, ['early', 'plugin', 'late']);
});

test('a throwing tick handler warns once and the rest still run', t => {
    const warn = t.mock.method(console, 'warn', () => {});
    const bot = new EventEmitter();
    const seen = [];
    startTickPhase(bot, 'late');
    const stop = onTick(bot, 'throws', () => { throw new Error('boom'); });
    onTick(bot, 'after', () => seen.push('after'));
    bot.emit('physicsTick');
    bot.emit('physicsTick');
    assert.deepEqual(seen, ['after', 'after']);
    assert.equal(warn.mock.callCount(), 1);
    stop();
    bot.emit('physicsTick');
    assert.deepEqual(seen, ['after', 'after', 'after']);
});

test('starting a tick phase twice does not add a second listener, and onTick needs a phase', () => {
    const bot = new EventEmitter();
    let runs = 0;
    startTickPhase(bot, 'late');
    startTickPhase(bot, 'late');
    onTick(bot, 'count', () => runs++);
    bot.emit('physicsTick');
    assert.equal(runs, 1);
    assert.throws(() => onTick(new EventEmitter(), 'x', () => {}), /tick phase/);
    assert.throws(() => startTickPhase(bot, 'middle'), /No tick phase/);
});

test('the tick reflexes are set up once, need the tick loop, and keep guardBotActions working around the body\'s pipelines', async () => {
    const bot = reflexBot();
    startTickPhase(bot, 'early');
    startTickPhase(bot, 'late');
    installReflexes(bot);
    const activate = bot.activateItem;
    assert.throws(() => installReflexes(bot), /Two modules are called "tick_reflexes"/);
    assert.equal(bot.activateItem, activate, 'a second set-up does not wrap twice');
    assert.throws(() => installReflexes(reflexBot()), /tick loop/);

    guardBotActions(bot);
    assert.equal(await bot.consume(), true);
    assert.equal(bot.consumed, 1);
    bot.activateItem(true);
    assert.deepEqual(bot.actions.at(-1), ['activate', true]);
});

test('reflexes are off with their mode off and follow the world query provider', () => {
    const me = { id: 0, name: 'player', type: 'player', position: new Vec3(0, 64, 0), height: 1.8 };
    const phantom = { id: 7, name: 'phantom', type: 'hostile', position: new Vec3(0, 64.5, 0.5), height: 0.5 };
    let selfDefense = true;
    const bot = reflexBot({
        entity: me,
        entities: { 0: me, 7: phantom },
        modes: { isOn: name => name === 'self_defense' && selfDefense },
    });
    startTickPhase(bot, 'early');
    startTickPhase(bot, 'late');
    installReflexes(bot);
    try {
        bot.emit('physicsTick');
        assert.equal(bot.attacks?.length, 1, 'a swooping phantom in reach is hit');

        // The entity table is hidden by the provider: the reflex no longer sees the phantom as present.
        answer(bot, WORLD_QUERIES, { entities: () => [me] });
        for (let i = 0; i < 11; i++) bot.emit('physicsTick');
        assert.equal(bot.attacks.length, 1, 'no hit through a provider that does not show it');

        answer(bot, WORLD_QUERIES, null);
        selfDefense = false;
        for (let i = 0; i < 11; i++) bot.emit('physicsTick');
        assert.equal(bot.attacks.length, 1, 'self_defense off turns its reflex off');
    } finally {
        answer(bot, WORLD_QUERIES, null);
    }
});

test('the hollow-block reflex jumps out only while self_preservation is on and obeys the query provider', () => {
    const composter = { name: 'composter', boundingBox: 'block' };
    const air = { name: 'air', boundingBox: 'empty' };
    let preservation = true;
    const bot = reflexBot({
        blockAt: pos => (pos.x === 0 && pos.y === 64 && pos.z === 0 ? composter : air),
        modes: { isOn: name => name === 'self_preservation' && preservation },
    });
    startTickPhase(bot, 'early');
    startTickPhase(bot, 'late');
    installReflexes(bot);
    bot.emit('physicsTick');
    assert.equal(bot.getControlState('jump'), true);
    assert.equal(bot.getControlState('forward'), true);

    // The provider hides the composter: no jump from a block the bot can not know about.
    try {
        answer(bot, WORLD_QUERIES, { believedAt: () => air });
        bot.controls.clear();
        bot.emit('physicsTick');
        assert.equal(bot.getControlState('jump'), false, 'a hidden hollow block does not trigger the reflex');
        assert.equal(bot.getControlState('forward'), false);
    } finally {
        answer(bot, WORLD_QUERIES, null);
    }

    preservation = false;
    bot.controls.clear();
    bot.emit('physicsTick');
    assert.equal(bot.controls.size, 0);
});
