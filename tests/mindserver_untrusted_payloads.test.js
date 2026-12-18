// What any socket can send before it has proved who it is must never take the MindServer down: an agent name
// that is not a string, or an acknowledgement callback that is not a function. A handler that throws here is an
// uncaught exception, which the test runner reports as a failure of this file.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { io as connect } from 'socket.io-client';
import { createMindServer, registerAgent, closeMindServer } from '../src/mindcraft/mindserver.js';

for (const method of ['log', 'warn', 'error']) console[method] = () => {};
const TOKEN = 'untrusted-payloads-control-token';
const savedToken = process.env.MINDCRAFT_CONTROL_TOKEN;
const savedHost = process.env.MINDCRAFT_BIND_HOST;
process.env.MINDCRAFT_CONTROL_TOKEN = TOKEN;
delete process.env.MINDCRAFT_BIND_HOST;

const dir = mkdtempSync(path.join(tmpdir(), 'ce-mindserver-untrusted-'));
const server = createMindServer(false, 0, { bots_dir: path.join(dir, 'bots'), sessions_dir: path.join(dir, 'sessions') });
await once(server, 'listening');
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
registerAgent({ profile: { name: 'PayloadBot' }, host: '127.0.0.1', port: 25565 }, 3500, 'payload-agent-token');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function open(auth = {}) {
    const socket = connect(ORIGIN, { transports: ['websocket'], reconnection: false, auth });
    await once(socket, 'connect');
    return socket;
}

after(async () => {
    await closeMindServer();
    rmSync(dir, { recursive: true, force: true });
    if (savedToken === undefined) delete process.env.MINDCRAFT_CONTROL_TOKEN;
    else process.env.MINDCRAFT_CONTROL_TOKEN = savedToken;
    if (savedHost === undefined) delete process.env.MINDCRAFT_BIND_HOST;
    else process.env.MINDCRAFT_BIND_HOST = savedHost;
});

test('an agent name that is not a string is refused before it is used as a key or in a message', async () => {
    const anonymous = await open();
    const errors = [];
    anonymous.on('agent-auth-error', (value) => errors.push(value.error));
    // an object whose toString is not a function can't be turned into a string
    for (const event of ['connect-agent-process', 'login-agent', 'bot-output'])
        anonymous.emit(event, { toString: 0 });
    anonymous.emit('get-settings', { toString: 0 });
    anonymous.emit('get-settings', ['PayloadBot']);
    await sleep(80);
    anonymous.close();
    assert.equal(errors.length, 5);
    assert.ok(errors.every(error => /Unauthorized agent process/.test(error)));
});

test('an agent socket that sends a callback that is not a function gets no answer and does no harm', async () => {
    const agent = await open({ agentToken: 'payload-agent-token' });
    agent.emit('get-settings', 'PayloadBot', 'not a function');
    agent.emit('get-settings', 'PayloadBot', 12);
    await sleep(80);
    const answer = await new Promise(resolve => agent.emit('get-settings', 'PayloadBot', resolve));
    agent.close();
    assert.equal(answer.settings.profile.name, 'PayloadBot');
});
