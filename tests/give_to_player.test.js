// SPDX-License-Identifier: CC0-1.0
// Handing items over used to listen for playerCollect only after the toss, and only for one event.
// The bot often picked its own stack back up first, so the one listener was consumed by the bot and
// the player was reported as never receiving the gift. These tests pin down the replacement.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Vec3 from 'vec3';
import { giveToPlayer, giveStandingPlan } from '../src/agent/library/skills.js';

function makeBot({ playerPos = new Vec3(3, 64, 0), stacks = [{ name: 'dirt', count: 3 }] } = {}) {
    const bot = new EventEmitter();
    bot.username = 'andy';
    bot.output = '';
    bot.interrupt_code = false;
    bot.entity = { id: 1, username: 'andy', name: 'player', position: new Vec3(0, 64, 0), height: 1.8, eyeHeight: 1.62 };
    bot.entities = { 1: bot.entity };
    bot.game = { gameMode: 'survival' };
    const player = {
        id: 2, username: 'SmokeTester', name: 'player', type: 'player',
        position: playerPos.clone(), height: 1.8, eyeHeight: 1.62,
    };
    bot.players = { SmokeTester: { username: 'SmokeTester', entity: player } };
    bot.entities[player.id] = player; // mineflayer keeps players in the entity table too
    bot.modes = { isOn: () => false, pause() {} };
    const slots = stacks.map((stack, slot) => ({ ...stack, slot, type: 3 }));
    bot.inventory = {
        slots,
        items: () => slots.filter(Boolean),
        findInventoryItem: name => slots.find(item => item?.name === name) ?? null,
    };
    // Nothing is worn: once the stacks are gone, discard looks at the equipment slots and finds them empty.
    bot.supportFeature = () => false;
    bot.getEquipmentDestSlot = () => 45;
    bot.lookAt = async () => {};
    bot.nextEntityId = 100;
    bot.tossed = [];
    // discard() throws a stack with bot.transfer, out of its own slot to outside the window (-999).
    bot.transfer = async ({ sourceStart: slot, destStart, count }) => {
        assert.equal(destStart, -999, 'the stack is thrown out of the window');
        assert.ok(slots[slot], 'the transfer has an item to throw');
        const thrown = slots[slot];
        thrown.count -= count;
        if (thrown.count === 0) slots[slot] = null;
        // The server spawns the item entity: spawn packet first, then the item metadata packet.
        // mineflayer's getDroppedItem() throws if it is read before that metadata arrives.
        const dropped = { name: thrown.name, count };
        let metadataReady = false;
        const entity = {
            id: bot.nextEntityId++, name: 'item', position: bot.entity.position.clone(),
            getDroppedItem: () => {
                if (!metadataReady) throw new TypeError("Cannot read properties of undefined (reading 'present')");
                return dropped;
            },
        };
        bot.tossed.push({ entity, count });
        bot.emit('entitySpawn', entity);
        metadataReady = true;
        bot.emit('itemDrop', entity);
        // A player standing on top of the landing spot can collect before toss() returns.
        await bot.onToss?.(bot, entity);
    };
    return { bot, player };
}

test('the target player collecting the tossed stack returns true with the exact count', async () => {
    const { bot, player } = makeBot();
    // Emitting from inside toss() proves the listener was registered before the stack existed.
    bot.onToss = (bot, entity) => bot.emit('playerCollect', player, entity);
    const given = await giveToPlayer(bot, 'dirt', 'SmokeTester', 3, { collectTimeoutMs: 500, pollMs: 10 });
    assert.equal(given, true);
    assert.match(bot.output, /SmokeTester received 3 dirt\./);
    assert.doesNotMatch(bot.output, /still on the ground|never received/);
});

test('case-insensitive recipient lookup still credits the actual pickup', async () => {
    const { bot, player } = makeBot();
    bot.onToss = (bot, entity) => bot.emit('playerCollect', player, entity);
    assert.equal(await giveToPlayer(bot, 'dirt', 'smoketester', 3, { collectTimeoutMs: 30, pollMs: 10 }), true);
    assert.equal(bot.tossed.length, 1);
});

test('case-insensitive lookup rejects gifts to the bot itself', async () => {
    const { bot } = makeBot();
    bot.players.andy = { username: 'andy', entity: bot.entity };
    assert.equal(await giveToPlayer(bot, 'dirt', 'ANDY', 3), false);
    assert.match(bot.output, /cannot give items to yourself/i);
    assert.equal(bot.tossed.length, 0);
});

test('the bot picking its own stack back up is not counted as a gift', async () => {
    const { bot } = makeBot();
    bot.onToss = (bot, entity) => bot.emit('playerCollect', bot.entity, entity);
    const given = await giveToPlayer(bot, 'dirt', 'SmokeTester', 3, { collectTimeoutMs: 100, pollMs: 10 });
    assert.equal(given, false);
    assert.match(bot.output, /SmokeTester received 0 of 3 dirt; 3 still on the ground near you\./);
    assert.doesNotMatch(bot.output, /received 3 dirt/);
});

test('someone else collecting the stack is not counted as a gift', async () => {
    const { bot, player } = makeBot();
    bot.onToss = (bot, entity) => bot.emit('playerCollect', { ...player, username: 'Bystander' }, entity);
    const given = await giveToPlayer(bot, 'dirt', 'SmokeTester', 3, { collectTimeoutMs: 100, pollMs: 10 });
    assert.equal(given, false);
    assert.match(bot.output, /received 0 of 3 dirt/);
});

test('a partial pickup reports how many arrived and how many are still on the ground', async () => {
    const { bot, player } = makeBot({ stacks: [{ name: 'dirt', count: 2 }, { name: 'dirt', count: 1 }] });
    bot.onToss = (bot, entity) => {
        if (bot.tossed.length === 1) bot.emit('playerCollect', player, entity);
    };
    const given = await giveToPlayer(bot, 'dirt', 'SmokeTester', 3, { collectTimeoutMs: 100, pollMs: 10 });
    assert.equal(given, false);
    assert.match(bot.output, /SmokeTester received 2 of 3 dirt; 1 still on the ground near you\./);
});

test('a timeout returns false and says the items are on the ground, never that they were never received', async () => {
    const { bot } = makeBot();
    const given = await giveToPlayer(bot, 'dirt', 'SmokeTester', 3, { collectTimeoutMs: 100, pollMs: 10 });
    assert.equal(given, false);
    assert.match(bot.output, /SmokeTester received 0 of 3 dirt; 3 still on the ground near you\./);
    assert.doesNotMatch(bot.output, /never received/);
});

test('a player on a pillar is measured horizontally, so a 3-block gap is still a toss, not an approach', async () => {
    const { bot, player } = makeBot({ playerPos: new Vec3(3, 66, 0) });
    bot.onToss = (bot, entity) => bot.emit('playerCollect', player, entity);
    const given = await giveToPlayer(bot, 'dirt', 'SmokeTester', 3, { collectTimeoutMs: 500, pollMs: 10 });
    assert.equal(given, true, 'a 3-block horizontal gap is within toss range even 2 blocks up');
    assert.match(bot.output, /SmokeTester received 3 dirt\./);
});

test('someone down in a hole has it dropped in from near the rim', async () => {
    assert.deepEqual(giveStandingPlan(1.8, { lowered: true }), { action: 'toss', distance: 1.8 });
    for (const [distance, action] of [[1, 'backoff'], [1.9, 'approach']]) assert.equal(giveStandingPlan(distance, { lowered: true }).action, action);
    // Two deep, and the player at the far side of it: the bot looks over the middle of the hole.
    const { bot, player } = makeBot({ playerPos: new Vec3(1.7, 62, 0.2) });
    const looks = [];
    bot.lookAt = at => { looks.push([at.x, at.y > 64.3 && at.y < 64.6, at.z]); return Promise.resolve(); };
    bot.onToss = (bot, entity) => bot.emit('playerCollect', player, entity);
    assert.equal(await giveToPlayer(bot, 'dirt', 'SmokeTester', 3, { collectTimeoutMs: 100, pollMs: 10 }), true, bot.output);
    assert.deepEqual(looks, [[1.5, true, 0.5]], 'and a little above it');
});

/** Hands three blocks over, and answers the angle up or down the server threw them at and the one the bot meant. */
async function throwsAt(bot, player, heard, meant) {
    let thrownAt = null;
    bot.onToss = (bot, entity) => { thrownAt = heard(); bot.emit('playerCollect', player, entity); };
    assert.equal(await giveToPlayer(bot, 'dirt', 'SmokeTester', 3, { collectTimeoutMs: 100, pollMs: 10 }), true, bot.output);
    assert.ok(Math.abs(thrownAt - meant()) < 0.01, `thrown at ${thrownAt.toFixed(2)}, meant ${meant().toFixed(2)}`);
}

test('it throws once its head is there, up and down too', async () => {
    const { bot, player } = makeBot();
    // As mineflayer turns: the server hears of a look a step each tick, unless it is forced, and the look is over once the
    // left-right angle is there.
    let asked = 0, sent = 1.5;
    bot.lookAt = (at, force) => { asked = Math.atan2(at.y - 65.62, 3); if (force) sent = asked; return Promise.resolve(); };
    bot.waitForTicks = ticks => { for (let n = 0; n < ticks; n++) sent += Math.max(-0.15, Math.min(0.15, asked - sent)); return Promise.resolve(); };
    await throwsAt(bot, player, () => sent, () => asked);
});

test('it throws once the server goes by the turn, also when the bot\'s own ticks come all at once', async () => {
    const { bot, player } = makeBot();
    // The server throws the way the bot faced a tick of its own before, 50 ms long.
    let asked = 1.5, sent = 1.5, known = 1.5, heard = 1.5;
    bot.lookAt = at => { asked = Math.atan2(at.y - 65.62, 3); return Promise.resolve(); };
    bot.waitForTicks = () => { sent = asked; return Promise.resolve(); };
    const server = setInterval(() => { heard = known; known = sent; }, 50);
    try { await throwsAt(bot, player, () => heard, () => asked); } finally { clearInterval(server); }
});

test('too close in means stepping back to toss range, not backing off to five blocks', () => {
    for (const distance of [0.5, 1, 1.49]) {
        const plan = giveStandingPlan(distance);
        assert.equal(plan.action, 'backoff');
        assert.ok(plan.distance >= 2 && plan.distance <= 3.5, `${plan.distance} is within toss range`);
    }
    assert.deepEqual(giveStandingPlan(2.6), { action: 'toss', distance: 2.6 });
    assert.deepEqual(giveStandingPlan(3.5), { action: 'toss', distance: 3.5 });
    assert.deepEqual(giveStandingPlan(8), { action: 'approach', distance: 3.2 });
    // A player two blocks up needs the full 2.5 blocks of horizontal room, otherwise the stack
    // passes over the pillar and lands behind it.
    for (const distance of [1.58, 1.8, 2.1]) {
        const plan = giveStandingPlan(distance, { elevated: true });
        assert.equal(plan.action, 'backoff');
        assert.equal(plan.distance, 2.5);
    }
    assert.deepEqual(giveStandingPlan(2.5, { elevated: true }), { action: 'toss', distance: 2.5 });
});

test('the bot tosses only from where every level toss lands within reach of a player who stays still', () => {
    // A stack tossed level lands 2.3 to 4 blocks off, and is picked up from about 1.4 blocks.
    const lands = [2.3, 4];
    const reach = 1.4;
    for (let distance = 0; distance <= 8; distance += 0.05) {
        if (giveStandingPlan(distance).action !== 'toss') continue;
        for (const landing of lands) {
            assert.ok(Math.abs(landing - distance) <= reach + 1e-9,
                `from ${distance.toFixed(2)} blocks, a toss that lands ${landing} blocks off is out of the player's reach`);
        }
    }
    // Nearer than that, a toss with a high lift sails past the player.
    for (const distance of [1.5, 1.65, 2, 2.5]) {
        assert.equal(giveStandingPlan(distance).action, 'backoff', `${distance} blocks off`);
    }
    assert.deepEqual(giveStandingPlan(1.65), { action: 'backoff', distance: 2.9 });
});

/**
 * A player 3.7 blocks off, and a pathfinder that is at its goal without a step: it counts in whole blocks.
 * `walks`: how far a pressed key takes the bot each time.
 */
async function aStepShort({ walks }) {
    const { bot, player } = makeBot({ playerPos: new Vec3(3.7, 64, 0) });
    const registryFactory = (await import('prismarine-registry')).default;
    const { setSettings } = await import('../src/agent/settings.js');
    const { initBot } = await import('../src/utils/mcdata.js');
    setSettings({ minecraft_version: '1.21.6', host: '127.0.0.1', port: 1, auth: 'offline' });
    const gameData = initBot('GameData');
    gameData.on('error', () => {});
    gameData.emit('login');
    gameData.end();
    bot.registry = registryFactory('1.21.6');
    bot.pathfinder = {
        getPathFromTo: function* () { yield { result: { status: 'success', path: [] } }; },
        setMovements() {},
        setGoal() {},
        goto: async goal => assert.equal(goal.isEnd(bot.entity.position.floored()), true),
    };
    const held = new Set();
    bot.setControlState = (key, on) => {
        if (on) held.add(key); else held.delete(key);
        if (key === 'forward' && on) bot.entity.position.x += walks;
    };
    bot.onToss = (bot, entity) => bot.emit('playerCollect', player, entity);
    return { bot, held };
}

test('the walk ends a step out of range, and the bot takes that step before it throws', async () => {
    const { bot, held } = await aStepShort({ walks: 0.4 });
    assert.equal(await giveToPlayer(bot, 'dirt', 'SmokeTester', 3, { collectTimeoutMs: 100, pollMs: 10 }), true, bot.output);
    assert.equal(held.size, 0, 'no key is left pressed');
});

test('after that step it aims once it stands up again', async () => {
    const { bot } = await aStepShort({ walks: 0.4 }), press = bot.setControlState, eyes = [];
    // It sneaks on that step, and the server tells it a moment after it stopped that its eyes are up again.
    bot.setControlState = (key, on) => {
        press(key, on);
        if (key !== 'sneak') return;
        if (on) bot.entity.eyeHeight = 1.27; else setTimeout(() => { bot.entity.eyeHeight = 1.62; }, 120);
    };
    bot.lookAt = () => { eyes.push(bot.entity.eyeHeight); return Promise.resolve(); };
    assert.equal(await giveToPlayer(bot, 'dirt', 'SmokeTester', 3, { collectTimeoutMs: 100, pollMs: 10 }), true, bot.output);
    assert.equal(eyes.at(-1), 1.62);
});

test('where it can\'t get into range its inventory is left untouched', async () => {
    const { bot, held } = await aStepShort({ walks: 0 });
    assert.equal(await giveToPlayer(bot, 'dirt', 'SmokeTester', 3), false);
    assert.equal(bot.tossed.length, 0);
    assert.equal(held.size, 0);
});

test('a recipient who leaves while the bot aims gets no discarded stack', async () => {
    const { bot } = makeBot();
    // A player who leaves goes from the player list and from the entities the bot knows of.
    bot.lookAt = async () => { delete bot.players.SmokeTester; delete bot.entities[2]; };
    assert.equal(await giveToPlayer(bot, 'dirt', 'SmokeTester', 3), false);
    assert.equal(bot.tossed.length, 0);
});
