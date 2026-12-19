// world.isChunkLoaded answers from the bot's loaded chunk columns, given block coordinates.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as world from '../src/agent/library/world.js';

// A bot whose world holds only the listed chunk columns, as "cx,cz" keys.
const botWithColumns = (...keys) => ({
    world: { getColumn: (cx, cz) => (keys.includes(`${cx},${cz}`) ? {} : undefined) },
});

test('a block in a loaded column is loaded; one in a column the bot does not have is not', () => {
    const bot = botWithColumns('0,0', '6,-2');
    assert.equal(world.isChunkLoaded(bot, 5, 12), true);
    assert.equal(world.isChunkLoaded(bot, 100, -20), true);
    assert.equal(world.isChunkLoaded(bot, 16, 0), false);
});

test('block coordinates map to their column, fractions and negatives included', () => {
    const bot = botWithColumns('-1,-1');
    assert.equal(world.isChunkLoaded(bot, -0.5, -16), true);
    assert.equal(world.isChunkLoaded(bot, -16.5, -1), false);
    assert.equal(world.isChunkLoaded(bot, 0, -1), false);
});

test('a bot with no world to ask has nothing loaded', () => {
    assert.equal(world.isChunkLoaded({}, 0, 0), false);
    assert.equal(world.isChunkLoaded({ world: { getColumn: () => null } }, 0, 0), false);
});
