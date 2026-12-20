// SPDX-License-Identifier: CC0-1.0
// useDoor finds the doors a hand can open with getHandOpenedDoors(), worked out from the game data rather
// than a fixed list. A game update that adds a door is picked up automatically, so this checks the derived
// list against the newest game data installed: the door must be there, and the iron door (redstone) must not.
import test from 'node:test';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import { getHandOpenedDoors, HAND_OPENED_DOORS } from '../src/utils/mcdata.js';

function newestGameData() {
    for (const version of [...minecraftData.supportedVersions.pc].reverse()) {
        const data = minecraftData(version);
        if (data?.blocksByName) return data;
    }
    throw new Error('no Java Edition game data installed');
}

test('getHandOpenedDoors lists every hand-opened door in the newest game data', () => {
    const data = newestGameData();
    const doors = Object.keys(data.blocksByName).filter(name => name.endsWith('_door') && name !== 'iron_door');
    const derived = getHandOpenedDoors();
    // The derived list must cover every door the game data has (it reads the same or newer data).
    const missing = doors.filter(name => !derived.includes(name));
    assert.deepEqual(missing, [], `doors missing for ${data.version.minecraftVersion}`);
});

test('getHandOpenedDoors never lists the iron door and has no duplicates', () => {
    const derived = getHandOpenedDoors();
    assert.ok(!derived.includes('iron_door'), 'iron doors need redstone, not a hand');
    assert.equal(new Set(derived).size, derived.length, 'no duplicate names');
});

test("the derived list is not pinned to one version's doors", () => {
    // The function reads the newest installed data, so it must include doors from across versions rather
    // than a snapshot of one. Spot-check that a door introduced after the first version is still present.
    const derived = getHandOpenedDoors();
    const versions = minecraftData.supportedVersions.pc;
    const oldest = minecraftData(versions[0]);
    const newestDoors = Object.keys(minecraftData(versions[versions.length - 1]).blocksByName)
        .filter(name => name.endsWith('_door') && name !== 'iron_door');
    // Any door the newest version has that the oldest did not must still be derived (e.g. copper, pale oak).
    const addedSinceOldest = newestDoors.filter(name => !oldest.blocksByName?.[name]);
    if (addedSinceOldest.length > 0) {
        const missing = addedSinceOldest.filter(name => !derived.includes(name));
        assert.deepEqual(missing, [], `doors added after ${versions[0]} are missing: ${missing.join(', ')}`);
    }
    assert.ok(derived.length > 0, 'there are hand-opened doors');
});

test('HAND_OPENED_DOORS stays consistent with getHandOpenedDoors', () => {
    assert.deepEqual(HAND_OPENED_DOORS, getHandOpenedDoors(), 'the const and the function agree');
});
