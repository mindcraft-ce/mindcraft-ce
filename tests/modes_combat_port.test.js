import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import { initModes } from '../src/agent/modes.js';
import { combat, TRAVEL } from '../src/agent/combat.js';
import { fixtureWorld, stubBot } from './helpers/fixture_world.js';
import { WORLD_QUERIES } from '../src/agent/library/world_queries.js';
import { answer } from './helpers/slots.js';

function baseBot(overrides = {}) {
    const bot = new EventEmitter();
    Object.assign(bot, {
        username: 'Bot', health: 20, food: 20, output: '', interrupt_code: false,
        registry: minecraftData('1.21.6'),
        entity: { position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, onGround: true },
        game: { dimension: 'minecraft:overworld', gameMode: 'survival' },
        entities: {}, players: {},
        inventory: { items: () => [], slots: {}, emptySlotCount: () => 36, findInventoryItem: () => null },
        blockAt: position => ({ name: 'air', position, boundingBox: 'empty' }),
        pathfinder: {
            goal: null, setMovements() {}, stop() {}, setGoal() {},
            getPathFromTo: function* () { yield { result: { status: 'success', path: [] } }; },
        },
        clearControlStates() {}, setControlState() {}, getControlState() { return false; },
        nearestEntity() { return null; },
        ...overrides,
    });
    return bot;
}

function baseAgent(bot, { runAction } = {}) {
    const started = [];
    const agent = {
        name: 'Bot', bot, shut_up: true, last_sender: null,
        prompter: { profile: {}, getInitModes: () => null },
        self_prompter: { isActive: () => false, stopLoop() {}, handleUserPromptedCmd() {} },
        clearBotLogs() { bot.output = ''; bot.interrupt_code = false; },
        requestInterrupt() { bot.interrupt_code = true; },
        isIdle: () => true,
        handleMessage() {},
        openChat() {},
        actions: {
            currentActionLabel: '', resume_func: null,
            runAction: runAction ?? ((label, action) => {
                started.push(label);
                return action().then(() => ({ message: '', interrupted: false }));
            }),
        },
    };
    initModes(agent);
    agent.bot.modes.loadJson(Object.fromEntries(Object.keys(agent.bot.modes.getJson()).map(name => [name, false])));
    return { agent, bot, started };
}

test('profile defaults turn aggression off everywhere except survival, with door_closing on', () => {
    const modesOf = name => JSON.parse(readFileSync(new URL(`../profiles/defaults/${name}.json`, import.meta.url))).modes;
    for (const name of ['_default', 'assistant', 'creative', 'god_mode']) {
        assert.equal(modesOf(name).aggression, false, name);
        assert.equal(modesOf(name).door_closing, true, name);
    }
    assert.equal(modesOf('survival').aggression, true);
    assert.equal(modesOf('survival').door_closing, true);
});

test('TRAVEL uses CE action names', () => {
    for (const label of ['action:goToCoordinates', 'action:goToRememberedPlace', 'action:moveAway', 'action:goToSurface'])
        assert.ok(TRAVEL.includes(label), label);
    assert.ok(!TRAVEL.includes('action:goTo'), 'the upstream command rename was skipped');
});

test('combat sends self_preservation to get away from a creeper when self_preservation is on', async t => {
    t.mock.method(console, 'log', () => {});
    const creeper = { id: 1, name: 'creeper', type: 'hostile', position: new Vec3(2, 64, 0) };
    const bot = baseBot({
        entities: { 1: creeper },
        nearestEntity: match => (match(creeper) ? creeper : null),
    });
    const started = [];
    const { agent } = baseAgent(bot, {
        runAction: (label, action) => {
            started.push(label);
            return action().then(() => ({ message: '', interrupted: false }));
        },
    });
    agent.bot.modes.setOn('self_preservation', true);
    agent.bot.modes.setOn('self_defense', true);
    bot.pathfinder.setGoal = () => { bot.interrupt_code = true; };
    await bot.modes.update();
    assert.deepEqual(started, ['mode:self_preservation']);
    assert.match(bot.modes.behavior_log, /creeper/i);
    await new Promise(resolve => setTimeout(resolve, 520));
});

test('self_preservation alone can retreat or flee a creeper with the other combat modes off', async t => {
    t.mock.method(console, 'log', () => {});
    const creeper = { id: 1, name: 'creeper', type: 'hostile', position: new Vec3(2, 64, 0) };
    const bot = baseBot({
        entities: { 1: creeper },
        nearestEntity: match => (match(creeper) ? creeper : null),
    });
    const started = [];
    const { agent } = baseAgent(bot, {
        runAction: (label, action) => {
            started.push(label);
            return action().then(() => ({ message: '', interrupted: false }));
        },
    });
    // Turn every mode off, then enable only self_preservation.
    agent.bot.modes.loadJson(Object.fromEntries(Object.keys(agent.bot.modes.getJson()).map(name => [name, false])));
    agent.bot.modes.setOn('self_preservation', true);
    bot.health = 6;
    bot.pathfinder.setGoal = () => { bot.interrupt_code = true; };
    await bot.modes.update();
    assert.deepEqual(started, ['mode:self_preservation']);
    assert.match(bot.modes.behavior_log, /creeper/i);
    await new Promise(resolve => setTimeout(resolve, 520));
});

test('a throwing mode is caught and later modes still update', async t => {
    const error = t.mock.method(console, 'error', () => {});
    let nearestCalls = 0;
    const bot = baseBot({
        blockAt: () => { throw new Error('mode boom'); },
        nearestEntity: () => { nearestCalls++; return null; },
    });
    const { agent } = baseAgent(bot);
    agent.bot.modes.setOn('self_preservation', true);
    agent.bot.modes.setOn('self_defense', true);
    await bot.modes.update();
    assert.ok(nearestCalls > 0, 'self_defense still updated after self_preservation threw');
    assert.ok(error.mock.calls.some(call => String(call.arguments[0]).includes('Error in mode self_preservation')));
});

test('modes do not start while an action is waiting to take over', async () => {
    let nearestCalls = 0;
    const bot = baseBot({
        nearestEntity: () => { nearestCalls++; return null; },
    });
    const { agent } = baseAgent(bot);
    agent.actions.waitingToStart = true;
    agent.bot.modes.setOn('self_defense', true);
    await bot.modes.update();
    assert.equal(nearestCalls, 0);
    agent.actions.waitingToStart = false;
    await bot.modes.update();
    assert.ok(nearestCalls > 0);
});

test('door_closing shuts an open door in reach through the world query provider', async t => {
    t.mock.method(console, 'log', () => {});
    const world = fixtureWorld({ min: [-4, 0, -4], max: [6, 6, 4] });
    world.fill('stone', [-4, 0, -4], [6, 0, 4]);
    world.set('oak_door', 2, 1, 0, { half: 'lower', open: true, facing: 'north' });
    const bot = stubBot(world);
    bot.activated = [];
    bot.activateBlock = block => { bot.activated.push(block); return Promise.resolve(); };
    const { agent } = baseAgent(bot);
    agent.bot.modes.setOn('door_closing', true);
    await bot.modes.update();
    assert.equal(bot.activated.length, 1);
    assert.equal(bot.activated[0].name, 'oak_door');

    // Hidden by a fair provider that finds nothing, the mode closes nothing.
    const hiddenWorld = fixtureWorld({ min: [-4, 0, -4], max: [6, 6, 4] });
    hiddenWorld.fill('stone', [-4, 0, -4], [6, 0, 4]);
    hiddenWorld.set('oak_door', 2, 1, 0, { half: 'lower', open: true, facing: 'north' });
    const hiddenBot = stubBot(hiddenWorld);
    hiddenBot.activated = [];
    hiddenBot.activateBlock = block => { hiddenBot.activated.push(block); return Promise.resolve(); };
    answer(hiddenBot, WORLD_QUERIES, { findBlocks: () => [], entities: () => [hiddenBot.entity] });
    try {
        const hidden = baseAgent(hiddenBot);
        hidden.agent.bot.modes.setOn('door_closing', true);
        await hiddenBot.modes.update();
        assert.deepEqual(hiddenBot.activated, []);
    } finally {
        answer(hiddenBot, WORLD_QUERIES, null);
    }
});

// A hurt bot that can't get away takes itself for cornered, and fights. One whose flight something else stopped is not:
// it may well have had somewhere to go, and is to go on getting away.
for (const stopped of [true, false]) {
    test(`a hurt bot whose flight ${stopped ? 'was stopped is not' : 'got it nowhere is'} cornered`, async t => {
        t.mock.method(console, 'log', () => {});
        const zombie = { id: 1, name: 'zombie', type: 'hostile', position: new Vec3(4, 64, 0), height: 1.95 };
        const sword = { name: 'iron_sword', type: 1, count: 1, slot: 36 };
        const bot = baseBot({
            health: 3, entities: { 1: zombie },
            nearestEntity: match => (match(zombie) ? zombie : null),
            inventory: { items: () => [sword], slots: {}, emptySlotCount: () => 35, findInventoryItem: () => null },
            blockAt: position => position.y < 64 ? { name: 'stone', position, boundingBox: 'block' } : { name: 'air', position, boundingBox: 'empty' },
        });
        const { agent } = baseAgent(bot);
        for (const mode of ['self_preservation', 'self_defense']) agent.bot.modes.setOn(mode, true);
        const start = Date.now();
        let late = 0;
        t.mock.method(Date, 'now', () => start + late);
        // The flight ends after one try: stopped by something else, or out of time.
        bot.pathfinder.setGoal = () => { if (stopped) bot.interrupt_code = true; else late = 60000; };
        await bot.modes.update();
        await new Promise(resolve => setTimeout(resolve, 600));
        assert.match(bot.modes.behavior_log, /Too hurt to fight, getting away from the zombie!/);
        assert.equal(combat.cornered_until > start + late, !stopped);
    });
}
