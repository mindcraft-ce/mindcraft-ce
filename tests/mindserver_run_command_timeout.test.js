// A command run from the page always gets an answer: the agent's own, an error when the agent disconnects
// before it answers (a restart, a crash), or an error when it has not answered in the time allowed.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { io as connect } from 'socket.io-client';
import * as mindserver from '../src/mindcraft/mindserver.js';

for (const method of ['log', 'warn', 'error']) console[method] = () => {};
const savedToken = process.env.MINDCRAFT_CONTROL_TOKEN;
const savedHost = process.env.MINDCRAFT_BIND_HOST;
delete process.env.MINDCRAFT_CONTROL_TOKEN;
delete process.env.MINDCRAFT_BIND_HOST;

const root = mkdtempSync(path.join(tmpdir(), 'ce-mindserver-run-command-'));
const server = mindserver.createMindServer(false, 0, {
    bots_dir: path.join(root, 'bots'), sessions_dir: path.join(root, 'sessions'), run_command_ms: 150,
});
await once(server, 'listening');
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const control = connect(ORIGIN, { transports: ['websocket'], reconnection: false });
await once(control, 'connect');
const ask = (event, ...args) => new Promise(resolve => control.emit(event, ...args, resolve));

async function agentInGame(name) {
    const token = `run-command-token-${name}`;
    mindserver.registerAgent({ profile: { name }, host: '127.0.0.1', port: 25565 }, 3700, token);
    const agent = connect(ORIGIN, { transports: ['websocket'], reconnection: false, auth: { agentToken: token } });
    await once(agent, 'connect');
    agent.emit('login-agent', name);
    await new Promise(resolve => setTimeout(resolve, 30));
    return agent;
}

after(async () => {
    control.close();
    await mindserver.closeMindServer();
    rmSync(root, { recursive: true, force: true });
    if (savedToken === undefined) delete process.env.MINDCRAFT_CONTROL_TOKEN;
    else process.env.MINDCRAFT_CONTROL_TOKEN = savedToken;
    if (savedHost === undefined) delete process.env.MINDCRAFT_BIND_HOST;
    else process.env.MINDCRAFT_BIND_HOST = savedHost;
});

test('the agent\'s own answer is passed on', async () => {
    const agent = await agentInGame('answers');
    agent.on('run-command', (from, command, callback) => callback({ result: `ran ${command.name} for ${from}`, error: null }));
    const res = await ask('run-command', 'answers', { name: 'stats', from: 'steve' });
    agent.close();
    assert.deepEqual(res, { result: 'ran stats for steve', error: null });
});

test('an agent that disconnects before answering is reported at once', async () => {
    const agent = await agentInGame('leaves');
    agent.on('run-command', () => setTimeout(() => agent.close(), 20));
    const started = Date.now();
    const res = await ask('run-command', 'leaves', { name: 'stats' });
    assert.match(res.error, /leaves disconnected/);
    assert.ok(Date.now() - started < 140, 'answered before the time allowed was up');
});

test('an agent that never answers is reported when the time allowed is up', async () => {
    const agent = await agentInGame('silent');
    agent.on('run-command', () => {});
    const res = await ask('run-command', 'silent', { name: 'stats' });
    agent.close();
    assert.match(res.error, /silent did not answer/);
});
