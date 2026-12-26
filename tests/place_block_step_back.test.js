// SPDX-License-Identifier: CC0-1.0
// A bot standing where it is asked to put a block steps back from the spot first. When it finds no way to
// step back, placeBlock says so and places nothing, like any other placement that can't be made. A stop
// that comes during the step back still stops the skill. The step back is on foot: it neither builds its way
// with blocks from the bag nor digs one, and in a small room it goes no further than out of the spot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import registryFactory from 'prismarine-registry';
import { placeBlock } from '../src/agent/library/skills.js';
import { withAction } from '../src/agent/action_context.js';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

// A bot standing in the cell it is to put cobblestone in, on stone, whose walks end with `walkError`.
function botOnTheSpot(dest, walkError) {
    const placed = [], walkedBy = [];
    const bot = {
        output: '', modes: { isOn: () => false }, game: { gameMode: 'survival' },
        registry: registryFactory('1.21.4'), version: '1.21.4',
        entity: { position: dest.offset(0.5, 0, 0.5) },
        blockAt: position => ({ name: position.equals(dest) || position.y > dest.y ? 'air' : 'stone', position }),
        inventory: { findInventoryItem: () => ({ name: 'cobblestone', type: 1 }) },
        equip: () => Promise.resolve(), lookAt: () => Promise.resolve(),
        pathfinder: { setMovements(movements) { walkedBy.push(movements); }, goto: () => Promise.reject(walkError()) },
        placeBlock: async block => { placed.push(block.name); },
    };
    return { bot, placed, walkedBy };
}

const noPath = () => Object.assign(new Error('No path to the goal!'), { name: 'NoPath' });

test('with no way to step back from the spot, placeBlock says so and places nothing', async () => {
    const dest = new Vec3(1, 64, 2);
    const { bot, placed } = botOnTheSpot(dest, noPath);
    assert.equal(await placeBlock(bot, 'cobblestone', dest.x, dest.y, dest.z), false);
    assert.match(bot.output, /Cannot place cobblestone at \(1, 64, 2\): could not step back from the spot/);
    assert.deepEqual(placed, []);
});

test('a stop during the step back still stops placeBlock', async () => {
    const dest = new Vec3(1, 64, 2);
    const controller = new AbortController();
    const owner = { id: 1, controller, signal: controller.signal, cleanups: new Set() };
    const { bot, placed } = botOnTheSpot(dest, () => {
        controller.abort(Object.assign(new Error('Action cancelled'), { code: 'interrupted' }));
        return noPath();
    });
    owner.bot = bot;
    await assert.rejects(withAction(owner, () => placeBlock(bot, 'cobblestone', dest.x, dest.y, dest.z)), /cancelled/i);
    assert.deepEqual(placed, []);
});

test('the step back places no block from the bag', async () => {
    const dest = new Vec3(1, 64, 2);
    const { bot, walkedBy } = botOnTheSpot(dest, noPath);
    await placeBlock(bot, 'cobblestone', dest.x, dest.y, dest.z);
    // What the pathfinder may build a way with, when left to itself: dirt and cobblestone.
    assert.equal(walkedBy.length, 1);
    assert.deepEqual(walkedBy[0].scafoldingBlocks, []);
    assert.equal(walkedBy[0].allow1by1towers, false);
});

// The real pathfinder and physics, in a hut of cobblestone on grass: inside from 0 to `size` - 1 on x and z, two
// high, with a pickaxe and dirt in the bag.
function botInHut(t, size, at) {
    const inside = v => v >= 0 && v < size, shell = v => v >= -1 && v <= size;
    const bot = pathfinderBot({
        blocks: (x, y, z) => y <= 69 ? 'stone' : y > 72 || !shell(x) || !shell(z) ? 'air'
            : y === 72 || !inside(x) || !inside(z) ? 'cobblestone' : 'air',
        position: at, items: [{ name: 'stone_pickaxe', count: 1 }, { name: 'dirt', count: 16 }, { name: 'chest', count: 1 }],
    });
    const placed = [];
    Object.assign(bot, {
        output: '', modes: { isOn: () => false }, waitForTicks: async () => {},
        placeBlock: async (block, face) => { placed.push({ cell: block.position.plus(face), from: bot.entity.position.clone() }); },
    });
    bot.inventory.findInventoryItem = name => bot.inventory.items().find(item => item.name === name) ?? null;
    let running = true;
    t.after(() => { running = false; bot.end(); });
    // the game's ticks go by while the skill waits on them, and what the pathfinder asks for is done
    (async () => {
        while (running) {
            await bot.tick();
            bot.requests.find(request => !request.settled)?.finish();
            await new Promise(resolve => setTimeout(resolve, 1));
        }
    })();
    return { bot, placed, asked: () => bot.requests.map(request => `${request.kind} ${request.block.name}`) };
}

test('in a small shelter the bot steps aside in it, and neither digs its wall nor builds', async t => {
    for (const [size, at] of [[3, new Vec3(1.5, 70, 1.5)], [2, new Vec3(0.5, 70, 0.5)]]) {
        const { bot, placed, asked } = botInHut(t, size, at);
        const spot = at.floored();
        assert.equal(await placeBlock(bot, 'chest', spot.x, spot.y, spot.z), true, bot.output);
        assert.deepEqual(asked(), []);
        assert.deepEqual(placed.map(({ cell }) => cell), [spot]);
        const { from } = placed[0];
        assert.ok(Math.abs(from.x - spot.x - 0.5) >= 0.8 || Math.abs(from.z - spot.z - 0.5) >= 0.8, `its body is out of the spot: ${from}`);
    }
});

test('with no room to step aside, it says so and leaves the walls standing', async t => {
    const { bot, placed, asked } = botInHut(t, 1, new Vec3(0.5, 70, 0.5));
    assert.equal(await placeBlock(bot, 'chest', 0, 70, 0), false);
    assert.match(bot.output, /could not step back from the spot without digging or building/);
    assert.deepEqual(asked(), []);
    assert.deepEqual(placed, []);
});

// Stone up to y 69 with one cell of it, at 0,69,0, dug out, and the bot about to drop into that hole.
function botOverHole(t, at, onGround) {
    const bot = pathfinderBot({
        blocks: (x, y, z) => (y <= 69 && !(x === 0 && y === 69 && z === 0) ? 'stone' : 'air'),
        position: at, items: [{ name: 'chest', count: 1 }],
    });
    const placed = [];
    Object.assign(bot, {
        output: '', modes: { isOn: () => false }, waitForTicks: ticks => bot.tick(ticks),
        placeBlock: async (block, face) => { placed.push({ cell: block.position.plus(face), from: bot.entity.position.clone() }); },
    });
    bot.entity.onGround = onGround;
    bot.inventory.findInventoryItem = name => bot.inventory.items().find(item => item.name === name) ?? null;
    let running = true;
    t.after(() => { running = false; bot.end(); });
    (async () => { while (running) { await bot.tick(); await new Promise(resolve => setTimeout(resolve, 1)); } })();
    return { bot, placed };
}

for (const [which, x, z, onGround] of [
    ['dropping into the middle', 0.5, 0.5, false], ['dropping into the far corner', 0.69, 0.69, false], ['that has just dug the floor', 0.69, 0.69, true],
]) {
    test(`a bot ${which} of the cell a block goes in steps out of it first`, async t => {
        const { bot, placed } = botOverHole(t, new Vec3(x, 70, z), onGround);
        assert.equal(await placeBlock(bot, 'chest', 0, 69, 0), true, bot.output);
        assert.equal(placed.length, 1);
        const { cell, from } = placed[0];
        assert.deepEqual([cell.x, cell.y, cell.z], [0, 69, 0]);
        assert.ok(Math.floor(from.x) !== 0 || Math.floor(from.z) !== 0, `it stands at ${from}`);
    });
}
