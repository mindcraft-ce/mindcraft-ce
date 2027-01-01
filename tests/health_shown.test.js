// How much health a model or a person is told the bot has: whole points, and 0 only for a bot that is dead.
import test from 'node:test';
import assert from 'node:assert/strict';
import { getCommand } from '../src/agent/commands/index.js';
import { getFullState } from '../src/agent/library/full_state.js';
import { shownHealth } from '../src/agent/library/health.js';
import { setSettings } from '../src/agent/settings.js';
import { initBot } from '../src/utils/mcdata.js';
import rootSettings from '../settings.js';
import { fixtureWorld, stubBot } from './helpers/fixture_world.js';
import { GAME_VERSION } from './helpers/game_version.js';

// The bot's status names its biome, from the game data that is loaded as a bot logs in. This one never connects.
setSettings({ ...rootSettings, host: '127.0.0.1', port: 1, minecraft_version: GAME_VERSION, auth: 'offline' });
const gameData = initBot('GameData');
gameData.on('error', () => {});
gameData.emit('login');
gameData.end();

function agentWith(health) {
    const bot = Object.assign(stubBot(fixtureWorld()), {
        health, food: 20, players: {}, rainState: 0, thunderState: 0, time: { timeOfDay: 1000 },
        inventory: { slots: [], items: () => [] }, modes: { getMiniDocs: () => '', getJson: () => ({}) },
    });
    return { name: bot.username, bot, isIdle: () => true, actions: { currentActionLabel: '' }, prompter: { profile: {} } };
}

test('health is rounded up, as the game draws its hearts', () => {
    assert.equal(shownHealth(0.4), 1);
    assert.equal(shownHealth(13.2), 14);
    assert.equal(shownHealth(20), 20);
    assert.equal(shownHealth(0), 0);
});

for (const [health, shown] of [[0.4, 1], [1, 1], [19.5, 20], [0, 0]])
    test(`a bot with ${health} health reads, and shows the page, ${shown}`, () => {
        const agent = agentWith(health);
        assert.match(getCommand('!stats').perform(agent), new RegExp(`- Health: ${shown} / 20\\n`));
        assert.equal(getFullState(agent).gameplay.health, shown);
    });
