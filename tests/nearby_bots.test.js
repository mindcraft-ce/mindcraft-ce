// What the bot reads of who is near: bots are near when it sees them near, like anyone, and not because they play on the same server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { initBot } from '../src/utils/mcdata.js';
import { setSettings } from '../src/agent/settings.js';
import rootSettings from '../settings.js';
import { getCommand } from '../src/agent/commands/index.js';
import convoManager from '../src/agent/conversation.js';
import { GAME_VERSION } from './helpers/game_version.js';

test('only bots that are near are told as nearby', () => {
    setSettings({ ...rootSettings, minecraft_version: GAME_VERSION, host: '127.0.0.1', port: 1, auth: 'offline' });
    const loader = initBot('GameData');
    loader.on('error', () => {});
    loader.emit('login');
    loader.end();
    convoManager.updateAgents([{ name: 'Bot', in_game: true }, { name: 'Tess', in_game: true }, { name: 'Kim', in_game: false }]);
    const player = (username, x) => ({ type: 'player', username, position: new Vec3(x, 64, 0) });
    const told = (...entities) => getCommand('!stats').perform({
        name: 'Bot', actions: { currentActionLabel: '' }, isIdle: () => true,
        bot: {
            username: 'Bot', entity: { position: new Vec3(0, 64, 0) }, game: { gameMode: 'survival' }, health: 20, food: 20, rainState: 0, thunderState: 0,
            time: { timeOfDay: 0 }, world: { getBiome: () => 0 }, modes: { getMiniDocs: () => 'Agent Modes:' }, entities: Object.fromEntries(entities.map((entity, i) => [i, entity])),
        },
    });
    const near = told(player('Tess', 10), player('Sam', 20));
    assert.match(near, /- Nearby Human Players: Sam\n- Nearby Bot Players: Tess\n/);
    assert.doesNotMatch(near, /Other Bots/);
    for (const text of [told(player('Tess', 500)), told()])
        assert.match(text, /- Nearby Human Players: None\.\n- Nearby Bot Players: None\.\n- Other Bots in the Game, Not Nearby: Tess\n/);
    convoManager.updateAgents([]);
});
