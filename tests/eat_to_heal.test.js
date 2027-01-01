// The meal a hurt bot eats to get its health back (self_preservation, skills.eatToHeal): when it starts, and when it is put down.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import { initModes } from '../src/agent/modes.js';
import { eatToHeal } from '../src/agent/library/skills.js';

const BREAD = { name: 'bread', count: 3, type: 1 }, SWORD = { name: 'iron_sword', count: 1, type: 2 };

function hurtBot(overrides = {}) {
    const bot = new EventEmitter();
    return Object.assign(bot, {
        username: 'Bot', health: 10, food: 12, output: '', interrupt_code: false, held: [],
        registry: minecraftData('1.21.6'),
        entity: { position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, onGround: true },
        game: { dimension: 'minecraft:overworld', gameMode: 'survival' },
        entities: {}, players: {},
        inventory: { items: () => [BREAD, SWORD], slots: {}, emptySlotCount: () => 30, findInventoryItem: () => null },
        blockAt: position => ({ name: 'air', position, boundingBox: 'empty' }),
        pathfinder: { goal: null, setMovements() {}, stop() {}, setGoal() {} },
        clearControlStates() {}, setControlState() {}, getControlState() { return false; },
        nearestEntity(match) { return Object.values(bot.entities).find(match) ?? null; },
        equip(item) { bot.held.push(item.name); return Promise.resolve(); },
        consume() { bot.food += 1; return Promise.resolve(); },
        deactivateItem() { bot.letGo = (bot.letGo ?? 0) + 1; },
        ...overrides,
    });
}

const zombieAt = (bot, x) => { bot.entities[7] = { id: 7, name: 'zombie', type: 'hostile', position: new Vec3(x, 64, 0), height: 1.95, isValid: true }; };

let minutes = 0;
/** The modes are one set for every bot and keep when the last meal was, so each test that runs them has a minute of its own. */
const ownMinute = t => t.mock.timers.enable({ apis: ['Date'], now: ++minutes * 60_000 });

function agentOf(bot, doing) {
    const started = [];
    const agent = {
        name: 'Bot', bot, shut_up: true, last_sender: null,
        prompter: { profile: {}, getInitModes: () => null },
        clearBotLogs() {}, requestInterrupt() {}, handleMessage() {}, openChat() {},
        isIdle: () => !agent.actions.currentActionLabel,
        actions: {
            currentActionLabel: doing, resume_func: null,
            runAction(label) { started.push(label); return Promise.resolve({ message: '', interrupted: false }); },
        },
    };
    initModes(agent);
    bot.modes.loadJson(Object.fromEntries(Object.keys(bot.modes.getJson()).map(name => [name, name === 'self_preservation'])));
    return { agent, started };
}

test('between two meals the bot asks whether it is still time to eat', async () => {
    const bot = hurtBot();
    let asked = 0;
    assert.equal(await eatToHeal(bot, () => { asked++; return bot.food < 13; }), false);
    assert.equal(bot.food, 13, 'one meal, and no second');
    assert.ok(asked > 0);
    assert.equal(bot.held.at(-1), 'iron_sword', 'the weapon is back in hand');
});

test('with nothing about, it eats until the stomach is full enough', async () => {
    const bot = hurtBot({ food: 15 });
    assert.equal(await eatToHeal(bot), true);
    assert.equal(bot.food, 18);
});

test('a meal under way is put down when it is no longer time for it', async () => {
    const bot = hurtBot({ consume: () => new Promise(() => {}) }); // a meal the server never finishes
    let time = true;
    setTimeout(() => { time = false; }, 150);
    const began = Date.now();
    assert.equal(await eatToHeal(bot, () => time), false);
    assert.ok(Date.now() - began < 1000, 'not waited out');
    assert.equal(bot.letGo, 1, 'the food is let go of');
    assert.equal(bot.held.at(-1), 'iron_sword');
});

test('a stop puts the meal down too', async () => {
    const bot = hurtBot({ consume: () => new Promise(() => {}) });
    setTimeout(() => { bot.interrupt_code = true; }, 150);
    await eatToHeal(bot);
    assert.equal(bot.letGo, 1);
});

test('the bot stops eating when a mob comes up to it', async t => {
    t.mock.method(console, 'log', () => {});
    ownMinute(t);
    const bot = hurtBot({ consume: () => new Promise(() => {}) });
    const { agent } = agentOf(bot, '');
    let meal = null;
    agent.actions.runAction = (label, action) => { meal = action(); return meal.then(() => ({ message: '', interrupted: false })); };
    await bot.modes.update();
    assert.match(bot.modes.behavior_log, /Eating to heal/);
    setTimeout(() => zombieAt(bot, 2), 150);
    await meal;
    assert.equal(bot.letGo, 1);
});

test('an attack that has just won is left to pick up what was dropped before a meal takes its place', async t => {
    ownMinute(t);
    const bot = hurtBot();
    const { agent, started } = agentOf(bot, 'action:attack');
    zombieAt(bot, 2);
    await bot.modes.update();
    assert.deepEqual(started, [], 'not with the zombie in reach');
    bot.entities = {};
    await bot.modes.update();
    t.mock.timers.tick(1000);
    await bot.modes.update();
    assert.deepEqual(started, [], 'its loot first');
    agent.actions.currentActionLabel = '';
    await bot.modes.update();
    assert.deepEqual(started, ['mode:self_preservation'], 'and then the meal');
});

test('an attack that goes on is stopped for the meal after a few seconds, and at once when health is very low', async t => {
    ownMinute(t);
    const slow = hurtBot(), { started } = agentOf(slow, 'action:attack');
    zombieAt(slow, 2);
    await slow.modes.update();
    slow.entities = {};
    await slow.modes.update();
    assert.deepEqual(started, []);
    t.mock.timers.tick(3500);
    await slow.modes.update();
    assert.deepEqual(started, ['mode:self_preservation']);

    t.mock.timers.tick(10_000);
    const dying = hurtBot({ health: 4 }), low = agentOf(dying, 'action:attack');
    await dying.modes.update();
    assert.deepEqual(low.started, ['mode:self_preservation']);
});

test('a meal taken out of an attack at very low health is eaten, an archer in sight or not', async t => {
    t.mock.method(console, 'log', () => {});
    ownMinute(t);
    const bot = hurtBot({ health: 4, food: 15 }), { agent } = agentOf(bot, 'action:attack');
    bot.entities[8] = { id: 8, name: 'skeleton', type: 'hostile', position: new Vec3(12, 64, 0), height: 1.99, isValid: true };
    bot.consume = async () => { await new Promise(resolve => setTimeout(resolve, 250)); bot.food += 3; };
    let meal = null;
    agent.actions.runAction = (label, action) => { agent.actions.currentActionLabel = label; meal = action(); return meal.then(() => ({ message: '', interrupted: false })); };
    await bot.modes.update();
    await meal;
    assert.equal(bot.food, 18);
    assert.equal(bot.letGo, undefined, 'never put down');
});

test('no other action is waited for', async t => {
    ownMinute(t);
    const bot = hurtBot(), { started } = agentOf(bot, 'action:collectBlocks');
    await bot.modes.update();
    assert.deepEqual(started, ['mode:self_preservation']);
});
