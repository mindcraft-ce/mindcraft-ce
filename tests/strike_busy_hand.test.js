// The hit in passing: a busy bot that has a hostile within reach hits it with its best weapon, without stopping
// what it is doing. Swapping the item in hand for the weapon is only done while nothing else has the hand, and
// what was held is put back after the hit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import { initModes } from '../src/agent/modes.js';
import { combat } from '../src/agent/combat.js';
import { placeBlock } from '../src/agent/library/skills.js';
import { holdHand, handBusy } from '../src/agent/hand.js';

const SWORD = { name: 'iron_sword', type: 1, count: 1 };
const DIRT = { name: 'dirt', type: 2, count: 30 };
const BREAD = { name: 'bread', type: 3, count: 5 };

// A bot at work (collecting blocks), holding `held`, with a zombie two blocks off.
function busyBot(held) {
    const zombie = { id: 5, name: 'zombie', type: 'hostile', position: new Vec3(2, 64, 0), height: 1.95 };
    const bot = new EventEmitter();
    Object.assign(bot, {
        username: 'Bot', health: 20, food: 20, output: '', interrupt_code: false,
        registry: minecraftData('1.21.6'),
        entity: { id: 0, position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, onGround: true },
        game: { dimension: 'minecraft:overworld', gameMode: 'survival' },
        entities: { 5: zombie }, players: {},
        heldItem: held,
        inventory: { items: () => [SWORD, DIRT, BREAD], slots: {} },
        blockAt: position => ({ name: 'air', position, boundingBox: 'empty' }),
        pathfinder: { isBuilding: () => false, setMovements() {}, stop() {}, setGoal() {} },
        nearestEntity: match => (match(zombie) ? zombie : null),
        equips: [], hits: [],
        equip(item) { this.equips.push(item.name); this.heldItem = item; return Promise.resolve(); },
        attack(entity) { this.hits.push([entity.name, this.heldItem?.name]); },
        clearControlStates() {}, setControlState() {}, getControlState() { return false; },
    });
    const agent = {
        name: 'Bot', bot, shut_up: true,
        prompter: { profile: {}, getInitModes: () => null },
        self_prompter: { isActive: () => false },
        isIdle: () => false,
        actions: { currentActionLabel: 'action:collectBlocks' },
    };
    initModes(agent);
    for (const name of Object.keys(bot.modes.getJson())) bot.modes.setOn(name, name === 'self_defense');
    return { agent, bot };
}

test('with the hand free, the bot hits with its sword and then holds what it held before', async () => {
    const { agent, bot } = busyBot(DIRT);
    await combat.decide(agent);
    assert.deepEqual(bot.hits, [['zombie', 'iron_sword']]);
    assert.deepEqual(bot.equips, ['iron_sword', 'dirt']);
    assert.equal(bot.heldItem.name, 'dirt');
});

test('a hit that throws after the sword was taken still puts back what was held', async () => {
    const { agent, bot } = busyBot(DIRT);
    bot.attack = () => { throw new Error('out of reach'); };
    await combat.decide(agent);
    assert.deepEqual(bot.equips, ['iron_sword', 'dirt']);
    assert.equal(bot.heldItem.name, 'dirt');
});

test('with a window open, the bot hits with what it holds: an equip would move items through the window', async () => {
    const { agent, bot } = busyBot(DIRT);
    bot.currentWindow = { id: 3, type: 'minecraft:chest' };
    await combat.decide(agent);
    assert.deepEqual(bot.equips, []);
    assert.deepEqual(bot.hits, [['zombie', 'dirt']]);
});

test('while an item is in use (a meal), the item stays in the hand', async () => {
    const { agent, bot } = busyBot(BREAD);
    bot.usingHeldItem = true; // mineflayer's flag, set by consume() and activateItem()
    await combat.decide(agent);
    assert.deepEqual(bot.equips, []);
});

test('while an action holds a block it is placing, the block stays in the hand', async () => {
    const { agent, bot } = busyBot(DIRT);
    const release = holdHand(bot, 'place');
    try {
        await combat.decide(agent);
        assert.deepEqual(bot.equips, []);
    } finally {
        release();
    }
});

test('placeBlock holds the hand from taking the block until it is placed, and lets go after', async () => {
    const registry = minecraftData('1.21.6');
    const dest = new Vec3(1, 64, 2);
    const busy = [];
    const bot = {
        output: '', modes: { isOn: () => false }, game: { gameMode: 'survival' }, registry, version: '1.21.6',
        entity: { position: new Vec3(3.5, 64, 2.5) },
        blockAt: position => ({ name: position.y >= dest.y ? 'air' : 'stone', position, boundingBox: position.y >= dest.y ? 'empty' : 'block' }),
        inventory: { findInventoryItem: () => DIRT, items: () => [DIRT] },
        equip: () => { busy.push(['equip', handBusy(bot)]); return Promise.resolve(); },
        lookAt: () => Promise.resolve(),
        pathfinder: { setMovements() {}, goto: () => Promise.resolve() },
        placeBlock: () => { busy.push(['place', handBusy(bot)]); return Promise.resolve(); },
    };
    await placeBlock(bot, 'dirt', dest.x, dest.y, dest.z);
    assert.deepEqual(busy, [['equip', 'place'], ['place', 'place']]);
    assert.equal(handBusy(bot), null);
});
