// A session is saved with its bots' servers as they were set: a world opened to the LAN has another port each time, so
// one that is searched for is searched for again when the session is loaded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageServer } from './helpers/page_server.js';
import { getAgentSettings, setAgentServer } from '../src/mindcraft/mindserver.js';
import { readSession } from '../src/mindcraft/sessions.js';

test('a bot that searches for its world is saved as one that does, with the session\'s world the same', async t => {
    const server = await pageServer(t);
    await server.bot('Andy', { host: '127.0.0.1', port: -1, minecraft_version: 'auto' });
    setAgentServer('Andy', getAgentSettings('Andy'), { host: '127.0.0.1', port: 51234, minecraft_version: '1.21.4' });
    assert.equal((await (await server.page()).ask('save-session', { name: 'home' })).error, undefined);
    const { world, agents } = readSession('home');
    for (const saved of [world, agents[0].settings]) assert.deepEqual([saved.port, saved.minecraft_version], [-1, 'auto']);
});
