// A mob's state (a baby, a lit creeper) is read from its metadata by the name the game data gives each field,
// not by a fixed index: the index of a field moves when the game adds fields before it. Here the game data puts
// every field one place later than today's, and the reads still find them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import { isBabyPiglin, isHuntable, isHostile, watchAggro } from '../src/agent/library/mobs.js';
import { initModes } from '../src/agent/modes.js';
import { combat } from '../src/agent/combat.js';

const data = minecraftData('1.21.6');
// the game data of a version that added a field ahead of all the others
const moved = Object.create(data);
moved.entitiesByName = Object.fromEntries(Object.entries(data.entitiesByName)
    .map(([name, entity]) => [name, { ...entity, metadataKeys: ['added_field', ...(entity.metadataKeys ?? [])] }]));

// A mob as mineflayer has it under that game data: its metadata is a list indexed by the keys.
function mob(name, fields = {}, x = 3) {
    const keys = moved.entitiesByName[name].metadataKeys;
    const metadata = [];
    for (const [key, value] of Object.entries(fields)) metadata[keys.indexOf(key)] = value;
    return { id: Math.floor(Math.random() * 1e9), name, type: moved.entitiesByName[name].type, height: 1.7, position: new Vec3(x, 64, 0), metadata };
}

function botOn(registry) {
    const bot = new EventEmitter();
    bot.registry = registry;
    bot.inventory = { slots: [] };
    watchAggro(bot);
    bot.emit('end');
    return bot;
}

test('a baby piglin is known by its "baby" field, wherever it sits', () => {
    botOn(moved);
    const baby = mob('piglin', { baby: true });
    assert.equal(isBabyPiglin(baby), true);
    assert.equal(isHostile(baby), false);
    assert.equal(isBabyPiglin(mob('piglin', { immune_to_zombification: true })), false, 'another field set is not a baby');
});

test('a calf is not hunted, a grown cow is, by the "baby" field wherever it sits', () => {
    botOn(moved);
    assert.equal(isHuntable(mob('cow', { baby: true })), false);
    assert.equal(isHuntable(mob('cow', { baby: false, mob_flags: 1 })), true);
});

test('a lit creeper is known by its "swell_dir" field, wherever it sits', async () => {
    const bot = botOn(moved);
    const me = { id: 0, name: 'player', type: 'player', position: new Vec3(0, 64, 0), height: 1.8, onGround: true };
    // a creeper 5.5 blocks off, too far to count as close, that has begun to swell. The bot has a sword
    const creeper = mob('creeper', { swell_dir: 1 }, 5.5);
    const sword = { name: 'iron_sword', type: 1, count: 1 };
    Object.assign(bot, {
        username: 'Bot', health: 20, entity: me, entities: { 0: me, [creeper.id]: creeper }, players: {},
        game: { dimension: 'minecraft:overworld', gameMode: 'survival' }, heldItem: sword,
        inventory: { items: () => [sword], slots: {} },
        blockAt: position => ({ name: position.y < 64 ? 'stone' : 'air', position, boundingBox: position.y < 64 ? 'block' : 'empty' }),
        pathfinder: { isBuilding: () => false, setMovements() {}, stop() {}, setGoal() {} },
        nearestEntity: match => (match(creeper) ? creeper : null),
        clearControlStates() {}, setControlState() {}, getControlState() { return false; },
    });
    const agent = {
        name: 'Bot', bot, shut_up: true, prompter: { profile: {}, getInitModes: () => null },
        self_prompter: { isActive: () => false }, isIdle: () => true, actions: { currentActionLabel: '' },
    };
    initModes(agent);
    for (const name of Object.keys(bot.modes.getJson())) bot.modes.setOn(name, name === 'self_preservation' || name === 'self_defense');
    bot.modes.unPauseAll();
    const plan = await combat.decide(agent);
    assert.equal(plan?.owner, 'self_preservation');
    assert.match(plan.message, /creeper/i);
});

test('a baby villager, and an aiming blaze or skeleton, are known by field name too', async () => {
    botOn(moved);
    const { villagerOf, metadataField } = await import('../src/utils/mcdata.js');
    assert.equal(villagerOf(mob('villager', { baby: true })).baby, true);
    assert.equal(villagerOf(mob('villager', { baby: false })).baby, false);
    // the reflexes read a blaze's "flags" and an archer's "living_entity_flags" (its hand is in use)
    assert.equal(metadataField(mob('blaze', { flags: 1 }), 'flags'), 1);
    assert.equal(metadataField(mob('skeleton', { living_entity_flags: 1 }), 'living_entity_flags'), 1);
    assert.equal(metadataField(mob('skeleton', { health: 0 }), 'health'), 0);
});

test('game data before 1.19.4 names no fields: the fields are read at their old places', async () => {
    const old = minecraftData('1.18.2');
    assert.equal(old.entitiesByName.creeper.metadataKeys, undefined, 'this game data names no fields');
    botOn(old);
    const { metadataField } = await import('../src/utils/mcdata.js');
    const at = (name, index, value) => {
        const metadata = [];
        metadata[index] = value;
        return { id: 1, name, type: old.entitiesByName[name].type, position: new Vec3(3, 64, 0), metadata };
    };
    assert.equal(isHuntable(at('cow', 16, true)), false, 'a calf');
    assert.equal(isBabyPiglin(at('piglin', 17, true)), true);
    assert.equal(metadataField(at('creeper', 16, 1), 'swell_dir'), 1);
    assert.equal(metadataField(at('blaze', 16, 1), 'flags'), 1);
    assert.equal(metadataField(at('skeleton', 8, 1), 'living_entity_flags'), 1);
    assert.equal(metadataField(at('skeleton', 15, 4), 'mob_flags'), 4);
    assert.equal(metadataField(at('zombie', 9, 7), 'health'), 7);
    assert.equal(metadataField(at('zombie', 16, true), 'no_such_field'), undefined);
});
