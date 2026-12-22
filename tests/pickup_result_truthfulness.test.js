// SPDX-License-Identifier: CC0-1.0
import test, { before } from 'node:test';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import { initBot } from '../src/utils/mcdata.js';
import { pickupNearbyItems } from '../src/agent/library/skills.js';

const VERSION = '1.21.11';
const registry = minecraftData(VERSION);

before(() => {
    setSettings({ ...rootSettings, minecraft_version: VERSION, host: '127.0.0.1', port: 1, auth: 'offline' });
    const loader = initBot('PickupResultTest');
    loader.on('error', () => {});
    loader.emit('login');
    loader.end();
});

function fakeBot() {
    const bot = Object.assign(new EventEmitter(), {
        username: 'PickupResultTest',
        registry, version: VERSION, game: { minY: -64 },
        entity: { position: new Vec3(0, 64, 0), effects: {} },
        output: '', interrupt_code: false,
        inventory: { items: () => [], slots: [] }, entities: {},
        pathfinder: {
            bestHarvestTool: () => null,
            movements: null,
            setMovements(movements) { this.movements = movements; },
            setGoal() {},
            async goto() {},
        },
        blockAt() { return null; },
        nearestEntity: () => null,
    });
    return bot;
}

test('pickupNearbyItems returns false when no dropped items are collected', async () => {
    const bot = fakeBot();
    assert.equal(await pickupNearbyItems(bot), false);
    assert.match(bot.output, /No items were picked up/);
});

test('pickupNearbyItems returns true only after this bot collects the targeted entity', async () => {
    const bot = fakeBot();
    const item = { id: 7, name: 'item', position: new Vec3(1, 64, 0) };
    bot.entities[item.id] = item;
    bot.nearestEntity = predicate => bot.entities[item.id] && predicate(item) ? item : null;
    bot.pathfinder.goto = async () => {
        bot.emit('playerCollect', { username: bot.username }, item);
        delete bot.entities[item.id];
    };

    assert.equal(await pickupNearbyItems(bot), true);
    assert.match(bot.output, /Picked up 1 item entities/);
});

test('pickupNearbyItems does not mistake a despawned entity for a pickup', async () => {
    const bot = fakeBot();
    const item = { id: 8, name: 'item', position: new Vec3(1, 64, 0) };
    bot.entities[item.id] = item;
    bot.nearestEntity = predicate => bot.entities[item.id] && predicate(item) ? item : null;
    bot.pathfinder.goto = async () => { delete bot.entities[item.id]; };

    assert.equal(await pickupNearbyItems(bot), false);
    assert.match(bot.output, /No items were picked up/);
});

// One item lies a block away; `walk` is what the walk to it does.
function botWithItem(walk) {
    const bot = fakeBot();
    const item = { id: 9, name: 'item', position: new Vec3(1, 64, 0) };
    bot.entities[item.id] = item;
    bot.nearestEntity = predicate => bot.entities[item.id] && predicate(item) ? item : null;
    bot.pathfinder.goto = () => walk(bot, item);
    return bot;
}

test('an item collected before its walk ends in an error is still counted', async () => {
    const bot = botWithItem(async (bot, item) => {
        bot.emit('playerCollect', { username: bot.username }, item);
        delete bot.entities[item.id];
        throw new Error('The goal was changed before it could be completed!');
    });
    assert.equal(await pickupNearbyItems(bot), true);
    assert.match(bot.output, /Picked up 1 item entities\./);
});

test('an item another player collects is not counted', async () => {
    const bot = botWithItem(async (bot, item) => {
        bot.emit('playerCollect', { username: 'Steve' }, item);
        delete bot.entities[item.id];
    });
    assert.equal(await pickupNearbyItems(bot), false);
    assert.match(bot.output, /No items were picked up/);
});

test('an item picked up on the way to another is counted, and experience is not', async () => {
    const bot = botWithItem(async (bot, item) => {
        for (const other of [{ id: 20, name: 'item' }, { id: 21, name: 'experience_orb' }, item]) bot.emit('playerCollect', { username: bot.username }, other);
        delete bot.entities[item.id];
    });
    assert.equal(await pickupNearbyItems(bot), true);
    assert.match(bot.output, /Picked up 2 item entities\./);
});
