// How things stand, in a few judged lines: only what is worth acting on is said.
import test from 'node:test';
import assert from 'node:assert/strict';
import { situationLines } from '../../src/agent/situation/lines.js';
import { installSituation } from '../../src/agent/situation/install.js';
import { run } from '../../src/agent/framework/index.js';
import { SITUATION } from '../../src/models/points.js';
import { foodCarried } from '../../src/agent/library/had.js';
import { isWorn } from '../../src/agent/library/tool_wear.js';

// Situations are laid over one in which there is nothing to say, so each test shows what its own fact adds.
const fine = { freeSlots: 20, food: 12, timeOfDay: 3000, dimension: 'overworld', worn: [], here: { x: 0, y: 64, z: 0 }, home: null };
const lines = given => situationLines({ ...fine, ...given });

test('with nothing the matter nothing is said', () => assert.deepEqual(lines({}), []));

test('a bag that is filling up, and one that is full', () => {
    assert.match(lines({ freeSlots: 3 })[0], /3 slots/);
    assert.match(lines({ freeSlots: 0 })[0], /full/);
    assert.deepEqual(lines({ freeSlots: null }), [], 'a bag that can\'t say is not guessed about');
});

test('food that is running out', () => {
    assert.match(lines({ food: 2 })[0], /2 pieces/);
    assert.match(lines({ food: 0 })[0], /no food/i);
});

test('night is told before it falls and while it lasts, in minutes, and only where there is one', () => {
    assert.match(lines({ timeOfDay: 11800 })[0], /night in about 1 minute/i);
    assert.match(lines({ timeOfDay: 14000 })[0], /night.*about 8 more minutes/i);
    assert.deepEqual(lines({ timeOfDay: 14000, dimension: 'the_nether' }), []);
    assert.deepEqual(lines({ timeOfDay: 23500 }), []);
    assert.deepEqual(lines({ timeOfDay: undefined }), []);
});

test('where the clock is stopped no minutes are counted', () => {
    assert.deepEqual(lines({ timeOfDay: 12000, timeStandsStill: true }), []);
    assert.deepEqual(lines({ timeOfDay: 14000, timeStandsStill: true }), ['It is night.']);
});

test('tools about to break are named', () => {
    assert.match(lines({ worn: [{ name: 'iron_pickaxe', left: 6 }] })[0], /iron_pickaxe \(6 uses left\)/);
    assert.match(lines({ worn: [{ name: 'shears', left: 1 }] })[0], /shears \(1 use left\)/);
});

test('home is told when it is a walk away', () => {
    assert.match(lines({ home: { name: 'home', x: -140, y: 64, z: 0 } })[0], /home is 140 blocks west/i);
    assert.deepEqual(lines({ home: { name: 'home', x: -10, y: 64, z: 0 } }), []);
});

test('it is read off the bot, for whoever decides or acts, and never stops a request', () => {
    const items = [{ name: 'bread', count: 2 }, { name: 'stone_pickaxe', count: 1, maxDurability: 131, durabilityUsed: 128 }];
    const bot = { inventory: { items: () => items, emptySlotCount: () => 1 }, time: { timeOfDay: 13500, doDaylightCycle: true }, game: { dimension: 'overworld' },
        entity: { position: { x: 0, y: 64, z: 0 } } };
    const agent = { name: 'Andy', bot, memory_bank: { getJson: () => ({ mine: [5, 12, 5], Home: [200, 64, 0] }) } };
    installSituation(agent, { config: { situation: true }, foods: () => ({ bread: 5 }) });
    const told = role => run(agent, SITUATION, () => [], role).join('\n');
    for (const part of [/1 slot\b/, /2 pieces/, /night/i, /stone_pickaxe \(3 uses/, /Your Home is 200 blocks east/]) assert.match(told('brain'), part);
    for (const role of ['task', 'conversation', 'coding']) assert.match(told(role), /2 pieces/, role);
    bot.time.doDaylightCycle = false;
    assert.match(told('brain'), /It is night\.$/m);
    assert.equal(told('rp'), '');
    bot.inventory = null;
    assert.doesNotThrow(() => told('brain'));
});

test('what the bot does not eat by itself is no food', () => {
    const items = [{ name: 'rotten_flesh', count: 30 }, { name: 'bread', count: 3 }];
    const bot = { registry: { foodsByName: { rotten_flesh: {}, bread: {} } }, autoEat: { opts: { bannedFood: ['rotten_flesh'] } }, inventory: { items: () => items } };
    assert.equal(foodCarried(bot), 3);
});

test('a tool is worn at its last few uses, or at a small share of many', () => {
    const item = (maxDurability, durabilityUsed) => ({ maxDurability, durabilityUsed });
    assert.equal(isWorn(item(59, 50)), false);
    assert.equal(isWorn(item(59, 51)), true);
    assert.equal(isWorn(item(1561, 1482)), true, 'a diamond tool with 79 uses left');
    assert.equal(isWorn(item(1561, 1400)), false);
    assert.equal(isWorn({ name: 'bread' }), false, 'bread does not wear');
});

test('in creative mode neither the bag, the food nor the tools are spoken of', () => {
    const bot = { inventory: { items: () => [{ name: 'shears', maxDurability: 238, durabilityUsed: 237 }], emptySlotCount: () => 0 }, time: { timeOfDay: 14000 },
        game: { dimension: 'overworld', gameMode: 'creative' }, entity: { position: { x: 0, y: 64, z: 0 } } };
    const agent = { name: 'Andy', bot };
    installSituation(agent, { config: { situation: true } });
    assert.deepEqual(run(agent, SITUATION, () => [], 'task'), ['It is night, for about 8 more minutes.']);
});
