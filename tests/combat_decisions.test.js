// What combat.js decides for the enemies around the bot, and which mode it falls to. Only the decision is looked
// at here (combat.decide), not the run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import { initModes } from '../src/agent/modes.js';
import { combat } from '../src/agent/combat.js';
import { attackEntity } from '../src/agent/library/skills.js';

const SWORD = { name: 'iron_sword', type: 1, count: 1 };
const SHIELD = { name: 'shield', type: 2, count: 1 };

const mob = (id, name, x, z = 0) => ({ id, name, type: 'hostile', height: 1.8, position: new Vec3(x, 64, z), metadata: [] });

// A bot on open, flat ground with these mobs about, these modes on, and `items` carried.
function scene({ mobs = [], on = [], items = [SWORD], offHand = null, idle = true, action = '' }) {
    const bot = new EventEmitter();
    const me = { id: 0, name: 'player', type: 'player', position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, onGround: true, height: 1.8 };
    Object.assign(bot, {
        username: 'Bot', health: 20, food: 20, output: '', interrupt_code: false,
        registry: minecraftData('1.21.6'),
        entity: me,
        game: { dimension: 'minecraft:overworld', gameMode: 'survival' },
        entities: { 0: me }, players: {},
        heldItem: items[0] ?? null,
        inventory: { items: () => items, slots: { 45: offHand } },
        blockAt: position => (position.y < 64 ? { name: 'stone', position, boundingBox: 'block' } : { name: 'air', position, boundingBox: 'empty' }),
        pathfinder: {
            isBuilding: () => false, setMovements() {}, stop() {}, setGoal() {},
            getPathFromTo: function* () { yield { result: { status: 'success', path: [] } }; },
        },
        nearestEntity(match) {
            return mobs.filter(match).sort((a, b) => a.position.distanceTo(me.position) - b.position.distanceTo(me.position))[0] ?? null;
        },
        equip: () => Promise.resolve(),
        attack() {},
        clearControlStates() {}, setControlState() {}, getControlState() { return false; },
    });
    for (const entity of mobs) bot.entities[entity.id] = entity;
    const agent = {
        name: 'Bot', bot, shut_up: true,
        prompter: { profile: {}, getInitModes: () => null },
        self_prompter: { isActive: () => false },
        isIdle: () => idle,
        actions: { currentActionLabel: action },
    };
    initModes(agent);
    for (const name of Object.keys(bot.modes.getJson())) bot.modes.setOn(name, on.includes(name));
    bot.modes.unPauseAll(); // the modes are shared by the whole process: a fight in another test may have paused them
    return { agent, bot };
}

test('a creeper close by is backed away from with a shield in the off hand and aggression off', async () => {
    const { agent } = scene({ mobs: [mob(1, 'creeper', 4)], on: ['self_preservation', 'self_defense'], offHand: SHIELD });
    const plan = await combat.decide(agent);
    assert.equal(plan?.owner, 'self_preservation');
    assert.match(plan.message, /creeper/i);
    assert.doesNotMatch(plan.message, /Fighting/);
});

test('a creeper close by is backed away from with aggression on', async () => {
    const { agent } = scene({ mobs: [mob(1, 'creeper', 4)], on: ['self_preservation', 'self_defense', 'aggression'] });
    const plan = await combat.decide(agent);
    assert.equal(plan?.owner, 'self_preservation');
    assert.doesNotMatch(plan.message, /Fighting/);
});

test('with self_preservation off, self_defense backs away from a creeper, whichever modes are on', async () => {
    for (const on of [['self_defense'], ['self_defense', 'aggression']]) {
        for (const offHand of [null, SHIELD]) {
            const { agent } = scene({ mobs: [mob(1, 'creeper', 4)], on, offHand });
            const plan = await combat.decide(agent);
            assert.equal(plan?.owner, 'self_defense', `${on} ${offHand?.name ?? 'no shield'}`);
            assert.match(plan.message, /Backing away/);
        }
    }
});

// The bot's pvp plugin, standing in for a fight: the mob it is told to attack dies at once.
function fights(bot, mobs) {
    const fought = [];
    bot.pvp = {
        target: undefined,
        attack(entity) {
            fought.push(entity.name);
            entity.isValid = false;
            mobs.splice(mobs.indexOf(entity), 1);
            delete bot.entities[entity.id];
        },
        stop() { this.target = undefined; return Promise.resolve(); },
    };
    bot.pathfinder.goto = () => Promise.resolve();
    return fought;
}

test('with aggression on, an archer 12 blocks off with an easy way to it is the one fought', async () => {
    const mobs = [mob(1, 'skeleton', 12)];
    const { agent, bot } = scene({ mobs, on: ['self_preservation', 'self_defense', 'aggression'] });
    const fought = fights(bot, mobs);
    const plan = await combat.decide(agent);
    assert.equal(plan?.owner, 'aggression');
    await plan.run();
    assert.deepEqual(fought, ['skeleton']);
    assert.match(bot.output, /Successfully defended self/);
});

test('a chosen fight leaves self_defense on: a hurt bot in an attack still gets away from a zombie', async () => {
    const cow = { id: 2, name: 'cow', type: 'animal', height: 1.4, position: new Vec3(2, 64, 2), metadata: [] };
    const mobs = [cow, mob(1, 'zombie', -2)];
    const { agent, bot } = scene({ mobs, on: ['self_preservation', 'self_defense', 'aggression'], idle: false, action: 'action:attack' });
    // the attack: attackEntity pauses what it pauses, and the cow lives on while the fight goes on
    bot.pvp = { attack() {}, stop: () => Promise.resolve() };
    bot.interrupt_code = true; // it is stopped after its first round
    await attackEntity(bot, cow, true);
    assert.equal(bot.modes.isPaused('self_defense'), false, 'self_defense is not paused');
    bot.interrupt_code = false;
    bot.health = 6;
    bot.lastDamageTime = Date.now();
    const plan = await combat.decide(agent);
    assert.equal(plan?.owner, 'self_preservation');
    assert.match(plan.message, /Too hurt to fight/);
});

test('with aggression off, self_defense fights a zombie 6 blocks off that has a walk to the bot', async () => {
    const mobs = [mob(1, 'zombie', 6)];
    const { agent, bot } = scene({ mobs, on: ['self_preservation', 'self_defense'] });
    const fought = fights(bot, mobs);
    const plan = await combat.decide(agent);
    assert.equal(plan?.owner, 'self_defense');
    await plan.run();
    assert.deepEqual(fought, ['zombie']);
});

test('with self_preservation off, self_defense fights on however hurt', async () => {
    const mobs = [mob(1, 'zombie', 3)];
    const { agent, bot } = scene({ mobs, on: ['self_defense'] });
    const fought = fights(bot, mobs);
    bot.health = 5;
    bot.lastDamageTime = Date.now();
    const plan = await combat.decide(agent);
    assert.equal(plan?.owner, 'self_defense');
    await plan.run();
    assert.deepEqual(fought, ['zombie']);
});

test('self_defense does not take over a fight the bot is already in with that enemy', async () => {
    const zombie = mob(1, 'zombie', 2);
    const { agent, bot } = scene({ mobs: [zombie], on: ['self_preservation', 'self_defense'], idle: false, action: 'action:attack' });
    bot.pvp = { target: zombie, attack() {}, stop: () => Promise.resolve() };
    bot.lastDamageTime = Date.now(); // hit, standing at the zombie
    const plan = await combat.decide(agent);
    assert.equal(plan, null);
});

test('a self_defense fight lets a zombie go that runs off, instead of chasing it out of reach', async () => {
    const zombie = mob(1, 'zombie', 5);
    const mobs = [zombie];
    const { agent, bot } = scene({ mobs, on: ['self_preservation', 'self_defense'] });
    const fought = fights(bot, mobs);
    bot.pvp.attack = entity => {
        fought.push(entity.name);
        if (fought.length === 1) entity.position = new Vec3(20, 64, 0); // hit once, it runs off
        else { mobs.splice(mobs.indexOf(entity), 1); delete bot.entities[entity.id]; } // chased, it is caught
    };
    const plan = await combat.decide(agent);
    assert.equal(plan?.owner, 'self_defense');
    await plan.run();
    assert.deepEqual(fought, ['zombie']);
});
