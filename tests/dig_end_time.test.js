// While the bot digs a block for an action, bot._digEndTime is when the dig will be done. self_preservation reads it
// under water: a dig within two seconds of done is left to finish before the bot goes up for air, since one broken
// off starts again from nothing. Collecting (digInView) and breakBlockAt are how actions dig.
import test from 'node:test';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import blockFactory from 'prismarine-block';
import Vec3 from 'vec3';
import { digInView } from '../src/agent/library/mining.js';
import { breakBlockAt } from '../src/agent/library/skills.js';

const VERSION = '1.21.11';
const registry = minecraftData(VERSION);
const Block = blockFactory(VERSION);

function obsidian() {
    const block = Block.fromStateId(registry.blocksByName.obsidian.defaultState, 0);
    block.position = new Vec3(1, 64, 0);
    return block;
}

// A bot whose dig is left pending until the test ends it, and what _digEndTime was when the dig began.
function digger(block) {
    let pending = null;
    const seen = [];
    const bot = {
        entity: { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62 },
        game: { gameMode: 'survival' },
        heldItem: { type: registry.itemsByName.diamond_pickaxe.id },
        blockAt: () => block,
        tool: { equipForBlock: async () => {} },
        digTime: () => 9400,
        dig: () => new Promise((resolve, reject) => { seen.push(bot._digEndTime); pending = { resolve, reject }; }),
    };
    return { bot, seen, finish: () => pending.resolve(), fail: () => pending.reject(new Error('Digging aborted')) };
}

for (const [name, dig] of [['collecting', (bot, block) => digInView(bot, block)],
    ['breakBlockAt', (bot, block) => breakBlockAt(bot, block.position.x, block.position.y, block.position.z)]]) {
    test(`${name} gives the end of its dig while it digs, and clears it after`, async () => {
        const block = obsidian();
        const { bot, seen, finish } = digger(block);
        const start = Date.now();
        const digging = dig(bot, block);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(seen.length, 1, 'the dig began');
        assert.ok(seen[0] >= start + 9400 && seen[0] <= Date.now() + 9400, `end ${seen[0] - start} ms after the start`);
        finish();
        await digging;
        assert.equal(bot._digEndTime, 0);
    });

    test(`${name} clears the end of a dig that is broken off`, async () => {
        const block = obsidian();
        const { bot, fail } = digger(block);
        const digging = dig(bot, block);
        await new Promise(resolve => setImmediate(resolve));
        fail();
        await assert.rejects(digging);
        assert.equal(bot._digEndTime, 0);
    });
}
