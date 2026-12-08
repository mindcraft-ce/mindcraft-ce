// SPDX-License-Identifier: CC0-1.0
// A bot standing where it is asked to put a block steps back from the spot first. When it finds no way to
// step back, placeBlock says so and places nothing, like any other placement that can't be made. A stop
// that comes during the step back still stops the skill.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import registryFactory from 'prismarine-registry';
import { placeBlock } from '../src/agent/library/skills.js';
import { withAction } from '../src/agent/action_context.js';

// A bot standing in the cell it is to put cobblestone in, on stone, whose walks end with `walkError`.
function botOnTheSpot(dest, walkError) {
    const placed = [];
    const bot = {
        output: '', modes: { isOn: () => false }, game: { gameMode: 'survival' },
        registry: registryFactory('1.21.4'), version: '1.21.4',
        entity: { position: dest.offset(0.5, 0, 0.5) },
        blockAt: position => ({ name: position.equals(dest) || position.y > dest.y ? 'air' : 'stone', position }),
        inventory: { findInventoryItem: () => ({ name: 'cobblestone', type: 1 }) },
        equip: () => Promise.resolve(), lookAt: () => Promise.resolve(),
        pathfinder: { setMovements() {}, goto: () => Promise.reject(walkError()) },
        placeBlock: async block => { placed.push(block.name); },
    };
    return { bot, placed };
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
