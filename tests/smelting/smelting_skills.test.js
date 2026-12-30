// How the smelting module stands in for the stock smelting skills: through the SMELT_WAY slot, which smeltItem and
// clearNearestFurnace ask first, unless the caller names a furnace.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clearNearestFurnace, smeltItem } from '../../src/agent/library/skills.js';
import { SMELT_WAY } from '../../src/agent/library/points.js';
import { answer } from '../helpers/slots.js';

/** A bot with nothing about it, so a stock skill gives up at once and says why. */
const bareBot = () => ({
    output: '', interrupt_code: false, entity: { position: { x: 0, y: 64, z: 0, distanceTo: () => 0 } },
    inventory: { items: () => [], slots: [] }, findBlocks: () => [], blockAt: () => null,
});

test('with a way of smelting set up, both skills hand it the work', async () => {
    const bot = bareBot();
    const asked = [];
    answer(bot, SMELT_WAY, {
        smeltItem: (b, name, num) => { asked.push([b === bot, name, num]); return Promise.resolve(true); },
        clearFurnace: b => { asked.push([b === bot, 'clear']); return Promise.resolve(false); },
    });
    assert.equal(await smeltItem(bot, 'sand', 12), true);
    assert.equal(await clearNearestFurnace(bot), false, 'its answer is the skill\'s');
    assert.deepEqual(asked, [[true, 'sand', 12], [true, 'clear']]);
    assert.equal(bot.output, '', 'the stock skills said nothing');
});

test('with none, the stock skill runs', async () => {
    const bot = bareBot();
    assert.equal(await smeltItem(bot, 'dirt', 1), false);
    assert.match(bot.output, /Cannot smelt dirt/);
});

test('a caller that names the furnace gets that furnace, the stock way', async () => {
    const bot = bareBot();
    answer(bot, SMELT_WAY, { smeltItem: () => assert.fail('asked to choose a furnace'), clearFurnace: () => assert.fail('asked to choose a furnace') });
    const named = { position: { x: 1, y: 64, z: 0 } };
    bot.openFurnace = block => { assert.equal(block, named); return Promise.reject(new Error('locked')); };
    assert.equal(await smeltItem(bot, 'dirt', 1, named), false);
    assert.equal(await clearNearestFurnace(bot, named), false);
    assert.match(bot.output, /Cannot smelt dirt[\s\S]*did not open/);
});
