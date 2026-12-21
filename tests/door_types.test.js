// SPDX-License-Identifier: CC0-1.0
// useDoor finds the doors a hand can open with getHandOpenedDoors(), read from the game data of the version
// the bot is on. These check the list follows that version and agrees with actsWhenClicked, the rule that
// decides whether a click opens the block.
import test from 'node:test';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import { getHandOpenedDoors, initBot, actsWhenClicked } from '../src/utils/mcdata.js';
import { setSettings } from '../src/agent/settings.js';
import rootSettings from '../settings.js';

// A bot pointed at a closed port never connects; telling it that it logged in loads the version's game data.
function logIn(version) {
    setSettings({ ...rootSettings, host: '127.0.0.1', port: 1, auth: 'offline', minecraft_version: version });
    const bot = initBot('GameData');
    bot.on('error', () => {});
    bot.emit('login');
    bot.end();
}
const newest = () => minecraftData.supportedVersions.pc.at(-1);
const doorsIn = version => Object.keys(minecraftData(version).blocksByName).filter(name => name.endsWith('_door'));

test('the doors are those of the version the bot is on', () => {
    logIn('1.20.4');
    const doors = getHandOpenedDoors();
    assert.ok(doors.includes('oak_door'));
    assert.ok(!doors.includes('pale_oak_door'), 'pale oak came in 1.21.4');
    logIn(newest());
    assert.deepEqual(getHandOpenedDoors().sort(), doorsIn(newest()).filter(name => name !== 'iron_door').sort());
});

test('a door is listed exactly when a click on it opens it', () => {
    logIn(newest());
    const doors = getHandOpenedDoors();
    for (const name of doorsIn(newest())) assert.equal(doors.includes(name), actsWhenClicked(name), name);
    assert.equal(new Set(doors).size, doors.length);
});
