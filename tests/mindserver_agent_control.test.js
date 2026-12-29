// Every start, stop and destroy the MindServer makes goes through the agent_control it was given, so a stand-in
// sees them all and the real agent processes are never reached from a test.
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

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const root = mkdtempSync(path.join(tmpdir(), 'ce-mindserver-control-'));
const settingsFor = (name, more = {}) => ({
    host: '127.0.0.1', port: 25565, minecraft_version: 'auto', auth: 'offline',
    profile: { name, model: 'test-model' }, init_message: 'Say hello.', ...more,
});

const calls = [];
const processes = new Map();
const control = {
    createAgent(settings) {
        calls.push(['createAgent', settings.profile.name]);
        mindserver.registerAgent(settings, 3600, `control-token-${settings.profile.name}`);
        return Promise.resolve({ success: true, error: null });
    },
    destroyAgentAndWait(name) {
        calls.push(['destroyAgentAndWait', name]);
        return Promise.resolve();
    },
    startAgent(name) { calls.push(['startAgent', name]); },
    stopAgent(name) { calls.push(['stopAgent', name]); },
    setRestartMessage(name, message) { calls.push(['setRestartMessage', name, message]); },
    getAgentProcess(name) { return processes.get(name); },
};

const server = mindserver.createMindServer(false, 0, {
    bots_dir: path.join(root, 'bots'), sessions_dir: path.join(root, 'sessions'), agent_control: control,
});
await once(server, 'listening');
const socket = connect(`http://127.0.0.1:${server.address().port}`, { transports: ['websocket'], reconnection: false });
await once(socket, 'connect');
const ask = (event, ...args) => new Promise(resolve => socket.emit(event, ...args, resolve));

after(async () => {
    socket.close();
    await mindserver.closeMindServer();
    rmSync(root, { recursive: true, force: true });
    if (savedToken === undefined) delete process.env.MINDCRAFT_CONTROL_TOKEN;
    else process.env.MINDCRAFT_CONTROL_TOKEN = savedToken;
    if (savedHost === undefined) delete process.env.MINDCRAFT_BIND_HOST;
    else process.env.MINDCRAFT_BIND_HOST = savedHost;
});

test('stop, start, stop-all and destroy go through agent_control', async () => {
    assert.equal((await ask('create-agent', settingsFor('ctl_a'))).success, true);
    assert.equal((await ask('create-agent', settingsFor('ctl_b'))).success, true);
    calls.length = 0;
    assert.equal((await ask('stop-agent', 'ctl_a')).success, true);
    assert.equal((await ask('start-agent', 'ctl_a')).success, true);
    assert.equal((await ask('stop-all-agents')).success, true);
    assert.equal((await ask('destroy-agent', 'ctl_b')).success, true);
    assert.deepEqual(calls, [
        ['stopAgent', 'ctl_a'],
        ['startAgent', 'ctl_a'],
        ['stopAgent', 'ctl_a'],
        ['stopAgent', 'ctl_b'],
        ['destroyAgentAndWait', 'ctl_b'],
    ]);
});

test('settings that start a stopped agent go through agent_control', async () => {
    const process = { initial_options: null, setInitialOptions(options) { this.initial_options = options; } };
    processes.set('ctl_a', process);
    calls.length = 0;
    const edited = settingsFor('ctl_a', { init_message: 'Start here.' });
    assert.equal((await ask('set-agent-settings', 'ctl_a', edited, { start: true })).success, true);
    await sleep(10);
    assert.deepEqual(calls, [['setRestartMessage', 'ctl_a', 'Start here.'], ['startAgent', 'ctl_a']]);
    assert.equal(process.initial_options.init_message, 'Start here.');
});

test('a restart starts an agent whose process is gone, and asks one that is connected to restart', async t => {
    calls.length = 0;
    assert.deepEqual(await ask('restart-agent', 'ctl_a'), { success: true });
    assert.deepEqual(calls, [['startAgent', 'ctl_a']]);

    const agent = connect(`http://127.0.0.1:${server.address().port}`, {
        transports: ['websocket'], reconnection: false, forceNew: true, auth: { agentToken: 'control-token-ctl_a' },
    });
    t.after(() => agent.close());
    await once(agent, 'connect');
    agent.emit('connect-agent-process', 'ctl_a');
    await new Promise(resolve => agent.emit('get-settings', 'ctl_a', resolve)); // answered once it is taken as connected
    calls.length = 0;
    const asked = once(agent, 'restart-agent');
    assert.deepEqual(await ask('restart-agent', 'ctl_a'), { success: true });
    await asked;
    assert.deepEqual(calls, []);
});
