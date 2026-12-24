// world.getNearestFreeSpace finds a spot to put a block down: air with firm ground under it. The air the
// bot itself stands in is not free. A crafting table or a furnace put there would go where the bot is. Nor is the
// air a mob or another player stands in: the server places no block into a body.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import * as world from '../src/agent/library/world.js';

// A bot on a flat dirt floor at y 63, with air above it. The search offers the air cells along x, nearest
// to the bot's feet first, as mineflayer's would.
function botOnFlatGround(position, others = {}) {
    const blockAt = pos => {
        const p = pos.floored();
        if (p.y === 63) return { name: 'dirt', position: p, drops: [1], diggable: true };
        return { name: 'air', position: p, drops: [], diggable: false };
    };
    const cells = [0, 1, 2, 3].map(x => new Vec3(x, 64, 0));
    const feet = position.floored();
    const findBlocks = ({ matching }) => cells
        .filter(cell => matching(blockAt(cell)))
        .sort((a, b) => a.distanceTo(feet) - b.distanceTo(feet));
    const entity = { position, width: 0.6, height: 1.8 };
    return { entity, entities: { 0: entity, ...others }, blockAt, findBlocks };
}

test('the cell the bot stands in is not a free space', () => {
    const bot = botOnFlatGround(new Vec3(0.5, 64, 0.5));
    assert.deepEqual(world.getNearestFreeSpace(bot, 1, 8), new Vec3(1, 64, 0));
});

test('nor is a cell the bot stands partly in, at the edge of its own', () => {
    const bot = botOnFlatGround(new Vec3(0.9, 64, 0.5));
    assert.deepEqual(world.getNearestFreeSpace(bot, 1, 8), new Vec3(2, 64, 0));
});

test('a square of free space keeps clear of the bot as well', () => {
    const bot = botOnFlatGround(new Vec3(1.5, 64, 0.5));
    // The square from (0, 64, 0) or (1, 64, 0) would take in the bot's cell.
    assert.deepEqual(world.getNearestFreeSpace(bot, 2, 8), new Vec3(2, 64, 0));
});

test('a cell a mob stands in, or reaches into, is not free either', () => {
    const horse = { type: 'animal', name: 'zombie_horse', position: new Vec3(1.9, 64, 0.5), width: 1.4, height: 1.6 };
    const bot = botOnFlatGround(new Vec3(0.5, 64, 0.5), { 7: horse });
    assert.deepEqual(world.getNearestFreeSpace(bot, 1, 8), new Vec3(3, 64, 0));
});

test('what a block can go into, an item or an arrow on the ground, leaves its cell free', () => {
    const item = { type: 'other', name: 'item', position: new Vec3(1.5, 64, 0.5), width: 0.25, height: 0.25 };
    const orb = { type: 'other', name: 'experience_orb', position: new Vec3(1.2, 64, 0.5), width: 0.5, height: 0.5 };
    const arrow = { type: 'projectile', name: 'arrow', position: new Vec3(1.7, 64, 0.5), width: 0.5, height: 0.5 };
    const bot = botOnFlatGround(new Vec3(0.5, 64, 0.5), { 7: item, 8: orb, 9: arrow });
    assert.deepEqual(world.getNearestFreeSpace(bot, 1, 8), new Vec3(1, 64, 0));
});
