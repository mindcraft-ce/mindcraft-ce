// putInChest and takeFromChest move the number asked for, over as many stacks as that takes, and say what became of it:
// how many went, how many are left when the chest or the bag is full, and why nothing did when the bot can't get there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import * as mc from '../src/utils/mcdata.js';
import { loadGameData } from './helpers/digging_bot.js';

loadGameData();
const skills = await import('../src/agent/library/skills.js');
const { getCommand } = await import('../src/agent/commands/index.js');
const { ActionManager } = await import('../src/agent/action_manager.js');

const CHEST = 27, BAG = 36;
const stack = (name, count) => ({ name, type: mc.getItemId(name), count, stackSize: 64 });
const fill = (size, stacks) => Array.from({ length: size }, (_, i) => (stacks[i] ? stack(...stacks[i]) : null));
const total = (slots, name) => slots.reduce((sum, item) => sum + (item?.name === name ? item.count : 0), 0);

/**
 * A bot at the origin with `bag` in its inventory and a chest three blocks off with `chest` in it. The window moves
 * items as mineflayer's does: from stack to stack, and an error once there is no room, with what fitted moved.
 */
function botAt({ bag = [], chest = [], walks = true, at = new Vec3(0.5, 64, 0.5), breaks = null }) {
    const block = { name: 'chest', position: new Vec3(3, 64, 0) };
    const bagSlots = fill(BAG, bag), chestSlots = fill(CHEST, chest);
    const calls = { opened: 0, closed: 0 };
    const move = (from, to, type, count) => {
        if (from.reduce((sum, item) => sum + (item?.type === type ? item.count : 0), 0) < count) throw new Error("Can't find it");
        for (let left = count; left > 0; left--) {
            const source = from.findIndex(item => item?.type === type);
            const there = to.find(item => item?.type === type && item.count < item.stackSize);
            const empty = to.indexOf(null);
            if (!there && empty < 0) throw new Error('destination full');
            if (there) there.count++; else to[empty] = { ...from[source], count: 1 };
            if (--from[source].count === 0) from[source] = null;
        }
    };
    const window = {
        inventoryStart: CHEST, inventoryEnd: CHEST + BAG,
        get slots() { return [...chestSlots, ...bagSlots]; },
        containerItems: () => chestSlots.filter(Boolean),
        deposit: async (type, _metadata, count) => { if (breaks) throw new Error(breaks); move(bagSlots, chestSlots, type, count); },
        withdraw: async (type, _metadata, count) => { if (breaks) throw new Error(breaks); move(chestSlots, bagSlots, type, count); },
        close: async () => { calls.closed++; },
    };
    const bot = {
        output: '', interrupt_code: false, on() {}, once() {}, emit() {}, removeListener() {},
        entity: { position: at, eyeHeight: 1.62 },
        modes: { isOn: mode => mode === 'cheat', pause() {}, unPauseAll() {} },
        // A walk is one /tp, which the server does or doesn't make.
        chat: message => { if (walks) bot.entity.position = new Vec3(...message.split(' ').slice(2).map(Number)); },
        findBlocks: ({ matching }) => ([].concat(matching).includes(mc.getBlockId('chest')) ? [block.position] : []),
        blockAt: pos => (block.position.equals(pos.floored()) ? block : null),
        inventory: { get slots() { return [...Array(9).fill(null), ...bagSlots]; }, items: () => bagSlots.filter(Boolean),
            findInventoryItem: name => bagSlots.find(item => item?.name === name) ?? null },
        openContainer: async () => { calls.opened++; return window; },
    };
    return { bot, calls, inBag: name => total(bagSlots, name), inChest: name => total(chestSlots, name) };
}

test('all of an item goes in, however many stacks it is', async () => {
    const { bot, inBag, inChest, calls } = botAt({ bag: [['cobblestone', 64], ['dirt', 3], ['cobblestone', 64], ['cobblestone', 64]] });
    assert.equal(await skills.putInChest(bot, 'cobblestone'), true, bot.output);
    assert.deepEqual([inBag('cobblestone'), inChest('cobblestone'), inBag('dirt')], [0, 192, 3]);
    assert.match(bot.output, /Successfully put 192 cobblestone in the chest\./);
    assert.equal(calls.closed, 1);
});

test('a number over one stack goes in, and no more than that', async () => {
    const { bot, inBag, inChest } = botAt({ bag: [['cobblestone', 64], ['cobblestone', 64]] });
    assert.equal(await skills.putInChest(bot, 'cobblestone', 100), true, bot.output);
    assert.deepEqual([inBag('cobblestone'), inChest('cobblestone')], [28, 100]);
});

test('asked for more than it has, it puts what it has and says that was all', async () => {
    const { bot, inChest } = botAt({ bag: [['cobblestone', 40], ['cobblestone', 30]] });
    assert.equal(await skills.putInChest(bot, 'cobblestone', 100), true);
    assert.equal(inChest('cobblestone'), 70);
    assert.match(bot.output, /put 70 cobblestone in the chest\. That was all you had\./);
});

const nearlyFull = [['cobblestone', 50], ...Array(25).fill(['dirt', 64])]; // room for 14 and a stack

test('a chest that fills up takes what fits, and the rest is told', async () => {
    const { bot, inBag, inChest, calls } = botAt({ bag: Array(3).fill(['cobblestone', 64]), chest: nearlyFull });
    assert.equal(await skills.putInChest(bot, 'cobblestone'), true, bot.output);
    assert.deepEqual([inBag('cobblestone'), inChest('cobblestone')], [114, 128]);
    assert.match(bot.output, /Put 78 of 192 cobblestone in the chest: it is full now\. You still have 114\./);
    assert.equal(calls.closed, 1);
});

test('a chest with no room is said to be full, and shut again', async () => {
    const { bot, inBag, calls } = botAt({ bag: [['cobblestone', 64]], chest: Array(27).fill(['dirt', 64]) });
    assert.equal(await skills.putInChest(bot, 'cobblestone'), false);
    assert.match(bot.output, /Could not put any cobblestone in the chest: it is full\./);
    assert.deepEqual([inBag('cobblestone'), calls.closed], [64, 1]);
});

test('a full bag takes what its stacks have room for, and says what stays in the chest', async () => {
    const bag = [['iron_ingot', 60], ...Array(35).fill(['dirt', 64])];
    const { bot, inBag, inChest, calls } = botAt({ bag, chest: [['iron_ingot', 64], ['iron_ingot', 10]] });
    assert.equal(await skills.takeFromChest(bot, 'iron_ingot'), true, bot.output);
    assert.deepEqual([inBag('iron_ingot'), inChest('iron_ingot')], [64, 70]);
    assert.match(bot.output, /Took 4 of 74 iron_ingot from the chest: your inventory is full now\. 70 are left in it\./);
    assert.equal(await skills.takeFromChest(bot, 'iron_ingot'), false);
    assert.match(bot.output, /Could not take any iron_ingot from the chest: your inventory is full\./);
    assert.equal(calls.closed, 2);
});

test('several stacks are taken out, up to the number asked for', async () => {
    const { bot, inBag, inChest } = botAt({ chest: [['iron_ingot', 64], ['dirt', 1], ['iron_ingot', 64]] });
    assert.equal(await skills.takeFromChest(bot, 'iron_ingot', 90), true, bot.output);
    assert.deepEqual([inBag('iron_ingot'), inChest('iron_ingot')], [90, 38]);
    assert.match(bot.output, /Successfully took 90 iron_ingot from the chest\./);
});

test('what stopped it is told, and the chest is shut', async () => {
    const { bot, calls } = botAt({ bag: [['cobblestone', 64]], breaks: 'the server said no' });
    assert.equal(await skills.putInChest(bot, 'cobblestone'), false);
    assert.match(bot.output, /Could not put any cobblestone in the chest: the server said no\./);
    assert.equal(calls.closed, 1);
});

test('a chest it cannot get to is left shut, and that is the reason', { timeout: 30000 }, async () => {
    for (const use of [bot => skills.putInChest(bot, 'cobblestone'), bot => skills.takeFromChest(bot, 'cobblestone'), bot => skills.viewChest(bot)]) {
        const { bot, calls } = botAt({ bag: [['cobblestone', 64]], walks: false, at: new Vec3(-20.5, 64, 0.5) });
        assert.equal(await use(bot), false);
        assert.match(bot.output, /Could not get to the chest at \(3, 64, 0\)\./);
        assert.equal(calls.opened, 0);
    }
});

test('a walk that ends short, with the chest within reach, will do', { timeout: 30000 }, async () => {
    const { bot, inChest } = botAt({ bag: [['cobblestone', 64]], walks: false, at: new Vec3(0.5, 64, 0.5) });
    assert.equal(await skills.putInChest(bot, 'cobblestone'), true, bot.output);
    assert.equal(inChest('cobblestone'), 64);
});

test('as a command, a chest that fills up is part of the job done', async () => {
    const { bot } = botAt({ bag: Array(3).fill(['cobblestone', 64]), chest: nearlyFull });
    const agent = { name: 'Bob', bot, clearBotLogs() { bot.output = ''; }, requestInterrupt() {}, isIdle: () => true };
    agent.actions = new ActionManager(agent);
    const result = await getCommand('!putInChest').perform.structured(agent, 'cobblestone', 192);
    assert.equal(result.status, 'partial');
    assert.match(result.message, /Put 78 of 192 cobblestone in the chest/);
});
