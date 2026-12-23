// Collecting water fills a bucket at a pond. A block with water beside it is not dug, as the water would run in;
// the water itself is taken up, not dug, and in a pond each source has more beside it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureWorld } from './helpers/fixture_world.js';
import { diggingBot, loadGameData } from './helpers/digging_bot.js';
import { collectBlockResult } from '../src/agent/library/skills.js';

// A bot on the bank of a pond three wide, whose bucket fills when it is used.
function botAtPond(items) {
    loadGameData();
    const world = fixtureWorld({ min: [-4, -4, -4], max: [8, 8, 4] });
    world.fill('stone', [-4, -1, -4], [8, 0, 4]);
    world.fill('water', [2, 0, -1], [4, 0, 1]);
    const goals = []; // where it was asked to walk
    const bot = diggingBot(world, { items, onGoto: async (b, goal) => { goals.push(goal); } });
    const carried = [...items];
    Object.assign(bot, {
        inventory: { ...bot.inventory, items: () => carried.map((name, slot) => ({ name, type: bot.registry.itemsByName[name].id, count: 1, slot })) },
        waitForTicks: () => Promise.resolve(), deactivateItem() {},
        activateItem() { if (carried[0] === 'bucket') carried[0] = 'water_bucket'; },
    });
    bot.inventory.slots = bot.inventory.items();
    bot.world.getBlockType = pos => bot.blockAt(pos)?.type; // the pathfinder looks at what lies under water
    return { bot, world, goals };
}

test('a bucket is filled at a pond, where every source has water beside it', async () => {
    const result = await collectBlockResult(botAtPond(['bucket']).bot, 'water', 1);
    assert.equal(result.status, 'ok', result.text);
    assert.deepEqual(result.gains, { water_bucket: 1 });
});

test('without a bucket the answer is that one is needed, not that there is no water', async () => {
    const result = await collectBlockResult(botAtPond([]).bot, 'water', 1);
    assert.equal(result.status, 'blocked');
    assert.match(result.text, /A bucket and reachable source block are required/);
});

test('stone with the pond beside it is still passed over', async () => {
    const { bot, world, goals } = botAtPond(['stone_pickaxe']);
    await collectBlockResult(bot, 'stone', 1);
    assert.ok(goals.length > 0, 'it went for some stone');
    for (const { pos } of goals.filter(goal => goal.pos))
        for (const [dx, dy, dz] of [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]])
            assert.notEqual(world.nameAt(pos.x + dx, pos.y + dy, pos.z + dz), 'water', `the stone at ${pos} has water beside it`);
});
