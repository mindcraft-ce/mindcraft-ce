// The page asks for an agent's settings each time it needs them, and keeps no copy: a copy goes stale when a
// session is loaded, when an agent is made again under the same name, and when the MindServer itself changes
// them (a mode the agent switched, a server address it resolved). What a card is drawn with comes in the
// agents' status.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { io as connect } from 'socket.io-client';
import * as sessions from '../src/mindcraft/sessions.js';
import * as mindserver from '../src/mindcraft/mindserver.js';

for (const method of ['log', 'warn', 'error']) console[method] = () => {};
const savedToken = process.env.MINDCRAFT_CONTROL_TOKEN;
const savedHost = process.env.MINDCRAFT_BIND_HOST;
delete process.env.MINDCRAFT_CONTROL_TOKEN;
delete process.env.MINDCRAFT_BIND_HOST;

const root = mkdtempSync(path.join(tmpdir(), 'ce-agent-settings-fresh-'));
const bots = path.join(root, 'bots');
const saves = path.join(root, 'sessions');
sessions.setDirs({ bots, sessions: saves });

const server = mindserver.createMindServer(false, 0, {
    bots_dir: bots, sessions_dir: saves, autosave_ms: 60000,
    agent_control: { async destroyAgentAndWait() {}, getAgentProcess() {} },
});
await once(server, 'listening');
const socket = connect(`http://127.0.0.1:${server.address().port}`, { transports: ['websocket'], reconnection: false });
await once(socket, 'connect');

after(async () => {
    socket.close();
    await mindserver.closeMindServer();
    rmSync(root, { recursive: true, force: true });
    if (savedToken === undefined) delete process.env.MINDCRAFT_CONTROL_TOKEN;
    else process.env.MINDCRAFT_CONTROL_TOKEN = savedToken;
    if (savedHost === undefined) delete process.env.MINDCRAFT_BIND_HOST;
    else process.env.MINDCRAFT_BIND_HOST = savedHost;
});

test('the agents\' status carries what a card is drawn with', async () => {
    const status = once(socket, 'agents-status');
    mindserver.registerAgent({
        host: '127.0.0.1', port: 25565, minecraft_version: '1.21.8', render_bot_view: true,
        profile: { name: 'viewer' },
    }, 3001, 'token-viewer');
    const [agents] = await status;
    const agent = agents.find(a => a.name === 'viewer');
    assert.equal(agent.minecraft_version, '1.21.8');
    assert.equal(agent.render_bot_view, true);
    assert.equal(agent.host, '127.0.0.1');
    assert.equal(agent.port, 25565);
});
