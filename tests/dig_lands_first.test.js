// A dig's time is fixed when it starts: five times as long off the ground, and five times again with the head
// under water. Before an action digs (collecting, breakBlockAt), the bot lands, or floats with its head out,
// where it can (bot.collectBlock.landFirst), and the dig's end is reckoned from where it digs.
import test from 'node:test';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import blockFactory from 'prismarine-block';
import Vec3 from 'vec3';
import { digInView } from '../src/agent/library/mining.js';
import { breakBlockAt } from '../src/agent/library/skills.js';

const registry = minecraftData('1.21.11');
const Block = blockFactory('1.21.11');

function obsidian() {
    const block = Block.fromStateId(registry.blocksByName.obsidian.defaultState, 0);
    block.position = new Vec3(1, 64, 0);
    return block;
}

// A bot in the water over the bottom: landFirst puts it on the ground.
function afloat(block) {
    const steps = [];
    const bot = {
        entity: { position: new Vec3(0.5, 64.4, 0.5), eyeHeight: 1.62, onGround: false },
        game: { gameMode: 'survival' },
        heldItem: { type: registry.itemsByName.diamond_pickaxe.id },
        blockAt: () => block,
        tool: { equipForBlock: async () => {} },
        collectBlock: { landFirst: () => { steps.push('land'); bot.entity.onGround = true; return Promise.resolve(); } },
        digTime: () => bot.entity.onGround ? 9400 : 47000,
        dig: () => { steps.push(`dig ${bot._digEndTime - Date.now() <= 9400 ? 'on the ground' : 'afloat'}`); return Promise.resolve(); },
    };
    return { bot, steps };
}

for (const [name, dig] of [['collecting', (bot, block) => digInView(bot, block)],
    ['breakBlockAt', (bot, block) => breakBlockAt(bot, block.position.x, block.position.y, block.position.z)]]) {
    test(`${name} lands before it digs`, async () => {
        const block = obsidian();
        const { bot, steps } = afloat(block);
        await dig(bot, block);
        assert.deepEqual(steps, ['land', 'dig on the ground']);
    });
}
