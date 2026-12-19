// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { getCommand } from '../src/agent/commands/index.js';
import { getVillagerProfession } from '../src/agent/library/world.js';

// A villager as mineflayer gives it on Java: entry 16 of its metadata says whether it is a baby, and the
// protocol sends that as a boolean, not a number.
const villager = (id, metadata) => ({ id, name: 'villager', type: 'mob', position: new Vec3(id, 64, 0), metadata });

test('a baby villager is not described as an adult', () => {
    assert.equal(getVillagerProfession(villager(1, { 16: true })), 'Unknown');
});

// With no entry for a job, a villager has none: the server sends only what differs from a new villager.
test('!entities lists a grown villager with no job as unemployed', () => {
    assert.equal(getVillagerProfession(villager(2, { 16: false })), 'Unemployed L1');
    const entities = { 1: villager(1, { 16: false }), 2: villager(2, {}) };
    const bot = { username: 'Bot', entity: { position: new Vec3(0, 64, 0) }, entities, players: {} };
    const text = getCommand('!entities').perform({ name: 'Bot', bot });
    assert.match(text, /id 1 \(Unemployed L1\) at \(1, 64, 0\), 1 away/);
    assert.match(text, /id 2 \(Unemployed L1\) at \(2, 64, 0\), 2 away/);
});

// From 26.1, entry 18 counts down while a villager shakes its head: a number, and not a job.
test('a jobless villager shaking its head is not read as one with a job', () => {
    const metadata = [];
    metadata[16] = false;
    metadata[18] = 9; // the head-shake count, part way down
    assert.equal(getVillagerProfession(villager(3, metadata)), 'Unemployed L1');
});

test('!entities lists a baby villager as a baby, which cannot trade', () => {
    const entities = {
        1: villager(1, { 16: false, 18: { villagerProfession: 9, level: 2 } }),
        2: villager(2, { 16: true, 18: { villagerProfession: 0, level: 1 } }),
    };
    const bot = { username: 'Bot', entity: { position: new Vec3(0, 64, 0) }, entities, players: {} };
    const text = getCommand('!entities').perform({ name: 'Bot', bot });
    assert.match(text, /id 1 \(Librarian L2\) at \(1, 64, 0\), 1 away/);
    assert.match(text, /id 2 \(baby, cannot trade\) at \(2, 64, 0\), 2 away/);
});
