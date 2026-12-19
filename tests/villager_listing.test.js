// SPDX-License-Identifier: CC0-1.0
// Trading with a villager takes its id, and !entities is where the model learns it. So every villager is
// listed with its id and job, however many there are, while a herd of cows is still cut short. A baby
// villager is known for one the same way everywhere it is asked about.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import registryFactory from 'prismarine-registry';
import rootSettings from '../settings.js';
import { getCommand } from '../src/agent/commands/index.js';
import { showVillagerTrades } from '../src/agent/library/skills.js';
import { villagerOf } from '../src/utils/mcdata.js';

const registry = registryFactory(rootSettings.minecraft_version);
const villager = (id, metadata) => ({ id, name: 'villager', type: 'mob', entityType: registry.entitiesByName.villager.id,
    position: new Vec3(id, 64, 0), metadata });
const librarian = { 18: { villagerType: 2, villagerProfession: 9, level: 2 } };

test('!entities lists every villager of a trading hall, with its id and job', () => {
    const entities = {};
    for (let id = 1; id <= 10; id++) entities[id] = villager(id, librarian);
    for (let id = 11; id <= 20; id++) entities[id] = { id, name: 'cow', type: 'animal', position: new Vec3(id, 64, 0), metadata: {} };
    const bot = { username: 'Bot', entity: { position: new Vec3(0, 64, 0) }, entities, players: {} };
    const text = getCommand('!entities').perform({ name: 'Bot', bot });
    for (let id = 1; id <= 10; id++) assert.match(text, new RegExp(`id ${id} \\(Librarian L2\\)`));
    assert.doesNotMatch(text, /villager\(s\):[^\n]*more further away/);
    assert.match(text, /10 cow\(s\):[^\n]*and 4 more further away/, 'a herd is still cut short');
});

test('a villager is read the same way whatever asks: a villager, its job and level, a baby or not', () => {
    assert.deepEqual(villagerOf(villager(1, { 16: false, ...librarian })), { baby: false, profession: 'Librarian', level: 2 });
    assert.equal(villagerOf(villager(2, { 16: 1 })).baby, true, 'a baby flag sent as a number');
    assert.equal(villagerOf(villager(3, { 16: true })).baby, true);
    assert.equal(villagerOf({ id: 4, name: 'zombie_villager', metadata: {} }), null, 'not a villager');
});

test('showVillagerTrades turns down a baby villager, whose baby flag came as a number', async () => {
    let opened = 0;
    const baby = villager(5, { 16: 1 });
    const bot = {
        output: '', interrupt_code: false, registry,
        entity: { position: new Vec3(4, 64, 0) }, entities: { 5: baby },
        openVillager: () => { opened++; return Promise.reject(new Error('a baby has no trades')); },
    };
    assert.equal(await showVillagerTrades(bot, 5), false);
    assert.equal(opened, 0, 'no trading window was opened');
    assert.match(bot.output, /baby/);
});
