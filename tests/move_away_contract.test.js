// SPDX-License-Identifier: CC0-1.0
import test, { before } from 'node:test';
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import settings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import { initBot } from '../src/utils/mcdata.js';
import { moveAway, moveAwayFromEntity } from '../src/agent/library/skills.js';

const VERSION = '1.21.11';
const registry = minecraftData(VERSION);

before(() => {
    setSettings({ ...settings, minecraft_version: VERSION, host: '127.0.0.1', port: 1, auth: 'offline' });
    const loader = initBot('MoveAwayContractTest');
    loader.on('error', () => {});
    loader.emit('login');
    loader.end();
});

function fakeBot({ destination = null, position = new Vec3(0, 64, 0) } = {}) {
    const bot = Object.assign(new EventEmitter(), {
        registry,
        version: VERSION,
        game: { minY: -64, gameMode: 'survival' },
        entity: { position, effects: {}, height: 1.8, isInWater: false },
        output: '',
        interrupt_code: false,
        oxygenLevel: 20,
        inventory: { items: () => [], slots: [] },
        entities: {},
        modes: { isOn: () => false, pause() {}, unpause() {} },
        chat() {},
        setControlState() {},
        pathfinder: {
            bestHarvestTool: () => null,
            setMovements() {},
            // mineflayer-pathfinder exposes getPathFromTo as a synchronous generator.
            // searchPath consumes each { result } yielded while the incremental search runs.
            *getPathFromTo() {
                yield {
                    result: {
                        status: 'success',
                        path: [{ x: 8, y: 64, z: 0 }],
                    },
                };
            },
            async goto() {
                if (destination) bot.entity.position = destination.clone();
            },
        },
        blockAt() { return null; },
    });
    return bot;
}

test('moveAway returns true only when the requested separation is reached', async () => {
    const bot = fakeBot({ destination: new Vec3(6, 64, 0) });
    assert.equal(await moveAway(bot, 5), true);
});

test('moveAway returns false when navigation completes without moving', async () => {
    const bot = fakeBot();
    assert.equal(await moveAway(bot, 5), false);
});

test('moveAway rejects invalid distances', async () => {
    const bot = fakeBot();
    assert.equal(await moveAway(bot, 0), false);
    assert.equal(await moveAway(bot, -1), false);
    assert.equal(await moveAway(bot, Number.NaN), false);
});

test('moveAwayFromEntity verifies actual separation from the target', async () => {
    const target = { name: 'target', position: new Vec3(2, 64, 0) };
    const bot = fakeBot({ destination: new Vec3(10, 64, 0) });
    assert.equal(await moveAwayFromEntity(bot, target, 5), true);

    const stalledBot = fakeBot();
    assert.equal(await moveAwayFromEntity(stalledBot, target, 5), false);
});

test('moveAwayFromEntity rejects invalid or missing targets', async () => {
    const bot = fakeBot();
    assert.equal(await moveAwayFromEntity(bot, null, 5), false);
    assert.equal(await moveAwayFromEntity(bot, { position: new Vec3(2, 64, 0) }, 0), false);
});

test('moveAwayFromEntity accepts a vertical escape even when the horizontal gap stays small', async () => {
    // The goal ends when the bot is far enough horizontally OR has escaped vertically
    // by more than distance + 1. A bot that climbs out of a pit reaches the goal that
    // way while still horizontally close; the verification must agree, not reject it
    // for the small horizontal gap alone.
    const target = { name: 'target', position: new Vec3(2, 64, 0) };
    // Horizontally ~1.6 blocks from the target (within distance 5) but 16 blocks up.
    const bot = fakeBot({ destination: new Vec3(3, 80, 0) });
    assert.equal(await moveAwayFromEntity(bot, target, 5), true);
});

test('moveAwayFromEntity verifies separation from every requested entity', async () => {
    const target = { name: 'target', position: new Vec3(2, 64, 0) };
    const other = { name: 'other', position: new Vec3(12, 64, 0) };
    const bot = fakeBot({ destination: new Vec3(10, 64, 0) });
    assert.equal(await moveAwayFromEntity(bot, target, 5, [other]), false);
});

// The pathfinder leaves the bot in the middle of a cell the goal accepts. From off the middle of the first cell that
// can be a little under the distance asked for, and it is still where the goal said to go.
test('a bot that reached a cell its goal accepts has moved away, wherever in its cell it started', async () => {
    const plain = fakeBot({ position: new Vec3(0.9, 64, 0.9), destination: new Vec3(5.5, 64, 1.5) });
    assert.equal(await moveAway(plain, 5), true, plain.output);

    const target = { name: 'target', position: new Vec3(0.9, 64, 0.5) };
    const fromEntity = fakeBot({ position: new Vec3(0.5, 64, 0.5), destination: new Vec3(-4.5, 64, 0.5) });
    assert.equal(await moveAwayFromEntity(fromEntity, target, 5), true, fromEntity.output);
});

// On a block lower than a full one the feet are in that block's own cell, and the pathfinder's path ends in the cell
// above it. A bot that walked the whole way there was told it had not.
for (const [ground, y] of [['a dirt path', 63.9375], ['a slab', 63.5]]) {
    test(`moveAway counts the distance on ${ground}`, async () => {
        const position = new Vec3(0.5, y, 0.5);
        const there = fakeBot({ position, destination: new Vec3(5.5, y, 0.5) });
        assert.equal(await moveAway(there, 5), true, there.output);

        const short = fakeBot({ position, destination: new Vec3(4.5, y, 0.5) });
        assert.equal(await moveAway(short, 5), false);
        assert.equal(await moveAway(fakeBot({ position }), 5), false, 'a bot that never moved is not away');
    });
}

test('on a full block the cell over the feet does not count as moved', async () => {
    assert.equal(await moveAway(fakeBot({ position: new Vec3(0.5, 64, 0.5) }), 0.5), false);
});

test('moveAwayFromEntity counts a climb that ends on a dirt path', async () => {
    const target = { name: 'target', position: new Vec3(0.5, 64, 0.5) };
    const bot = fakeBot({ position: new Vec3(1.5, 64, 0.5), destination: new Vec3(1.5, 70.9375, 0.5) });
    assert.equal(await moveAwayFromEntity(bot, target, 5), true, bot.output);
});
