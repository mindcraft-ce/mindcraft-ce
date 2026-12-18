// A command given during a fight waits for the fight to end before it takes over. While it waits, the modes ranked
// above the fight still look after the bot, as they do during the fight itself: a bot fighting beside lava, or
// under water, is pulled out when it has to be, and the command starts after that. The modes ranked at or below
// the fight wait with the command.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import { ActionManager } from '../src/agent/action_manager.js';
import { execute, initModes } from '../src/agent/modes.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function setup(t) {
    t.mock.method(console, 'log', () => {});
    const bot = new EventEmitter();
    Object.assign(bot, {
        output: '', interrupt_code: false, health: 20,
        modes: { unPauseAll() {}, flushBehaviorLog: () => '' },
        clearControlStates() {}, pathfinder: { stop() {} },
    });
    const messages = [];
    const agent = {
        bot,
        self_prompter: { isActive: () => false, stopLoop() {} },
        clearBotLogs() { bot.output = ''; bot.interrupt_code = false; },
        requestInterrupt() { bot.interrupt_code = true; },
        handleMessage: (source, message) => { messages.push(message); },
    };
    agent.actions = new ActionManager(agent);
    return { agent, bot, messages };
}

// A fight that runs until something stops it, marked in_combat as combat.js does.
function startFight(agent, bot) {
    return execute({ name: 'self_defense' }, agent, () => {
        bot.in_combat = true;
        return new Promise(() => {});
    });
}

test('self_preservation cuts in on a fight while a command waits for the fight, and the command starts after it', async t => {
    const { agent, bot, messages } = setup(t);
    void startFight(agent, bot);
    await wait(10);
    assert.equal(agent.actions.currentActionLabel, 'mode:self_defense');

    const ran = [];
    const command = agent.actions.runAction('action:goToPlayer', async () => { ran.push('goToPlayer'); return true; }, { timeout: 0 });
    await wait(30);
    assert.equal(agent.actions.waitingOn, 'self_defense', 'the command waits for the fight');

    // The bot is in lava: self_preservation goes at once, ahead of the waiting command.
    let out_of_lava;
    const escape = execute({ name: 'self_preservation' }, agent, () => new Promise(resolve => { out_of_lava = resolve; }));
    await wait(20);
    assert.equal(agent.actions.currentActionLabel, 'mode:self_preservation', 'self_preservation is not held back by the command');
    assert.deepEqual(ran, [], 'the command still waits while the bot gets out');
    bot.in_combat = false;
    await wait(150);
    assert.equal(agent.actions.currentActionLabel, 'mode:self_preservation', 'the command does not cut in on the escape');

    out_of_lava();
    await Promise.all([escape, command]);
    assert.deepEqual(ran, ['goToPlayer']);
    assert.equal(agent.actions.waitingOn, null);
    assert.deepEqual(messages, []);
});

test('a mode ranked at or below the one a command waits for does not cut in', async t => {
    const { agent, bot } = setup(t);
    void startFight(agent, bot);
    await wait(10);
    const command = agent.actions.runAction('action:goToPlayer', async () => true, { timeout: 0 });
    await wait(30);
    let started = false;
    const hunt = execute({ name: 'hunting' }, agent, async () => { started = true; });
    await wait(30);
    assert.equal(started, false);
    assert.equal(agent.actions.currentActionLabel, 'mode:self_defense');
    bot.in_combat = false;
    await Promise.all([command, hunt]);
});

function modeBot(overrides = {}) {
    const bot = new EventEmitter();
    Object.assign(bot, {
        username: 'Bot', health: 20, food: 20, output: '', interrupt_code: false,
        registry: minecraftData('1.21.6'),
        entity: { position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, onGround: true },
        game: { dimension: 'minecraft:overworld', gameMode: 'survival' },
        entities: {}, players: {},
        inventory: { items: () => [], slots: {}, emptySlotCount: () => 36, findInventoryItem: () => null },
        blockAt: position => ({ name: 'air', position, boundingBox: 'empty' }),
        clearControlStates() {}, setControlState() {}, getControlState() { return false; },
        nearestEntity() { return null; },
        ...overrides,
    });
    return bot;
}

test('the mode loop runs only the modes ranked above the one a command waits for', async t => {
    const error = t.mock.method(console, 'error', () => {});
    let nearestCalls = 0;
    // self_preservation reads the blocks around the bot first: a read that throws shows that it ran.
    const bot = modeBot({
        blockAt: () => { throw new Error('self_preservation ran'); },
        nearestEntity: () => { nearestCalls++; return null; },
    });
    const agent = {
        name: 'Bot', bot, shut_up: true,
        prompter: { profile: {}, getInitModes: () => null },
        self_prompter: { isActive: () => false, stopLoop() {} },
        isIdle: () => false,
        actions: { currentActionLabel: 'mode:self_defense', waitingToStart: true, waitingOn: 'self_defense' },
    };
    initModes(agent);
    bot.modes.loadJson(Object.fromEntries(Object.keys(bot.modes.getJson()).map(name => [name, ['self_preservation', 'self_defense'].includes(name)])));
    await bot.modes.update();
    assert.ok(error.mock.calls.some(call => String(call.arguments[1]).includes('self_preservation ran')), 'self_preservation runs');
    assert.equal(nearestCalls, 0, 'self_defense, the mode waited for, does not');

    // Waiting for its turn, with no mode to wait for, the command holds every mode back.
    error.mock.resetCalls();
    agent.actions.waitingOn = null;
    await bot.modes.update();
    assert.equal(error.mock.callCount(), 0);
    await tick();
});
