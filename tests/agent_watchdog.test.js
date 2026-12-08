// SPDX-License-Identifier: CC0-1.0
// An agent whose event loop is blocked loses its MindServer connection but never exits, so nothing
// restarts it. The MindServer's watchdog kills such a process once it has stayed away too long, and the
// agent's restart policy starts it again. Anything else that ends the wait (a reconnect, an exit, a
// replacement, a stop asked for) leaves the process alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { io } from 'socket.io-client';
import { createMindServer, registerAgent, logoutAgent, startAgentWatchdog } from '../src/mindcraft/mindserver.js';
import { AgentProcess } from '../src/process/agent_process.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// An agent process as the MindServer looks it up: its child process, which records the signals sent to it.
function fakeAgentProcess() {
    const child = {
        killed: false, exitCode: null, signalCode: null, signals: [],
        kill(signal) { this.signals.push(signal); this.killed = true; return true; },
    };
    return { process: child, stopping: false };
}

function watched(t, name, { delayMs = 20 } = {}) {
    t.mock.method(console, 'warn', () => {});
    registerAgent({ profile: { name } }, 3000, `token-${name}`);
    const agentProcess = fakeAgentProcess();
    const processes = { [name]: agentProcess };
    startAgentWatchdog(name, { delayMs, processOf: agentName => processes[agentName] });
    return { agentProcess, child: agentProcess.process, processes };
}

test('a hung agent that stays away is killed', async t => {
    const { child } = watched(t, 'hung_agent');
    await sleep(60);
    assert.deepEqual(child.signals, ['SIGKILL']);
});

test('an agent that has exited is left alone', async t => {
    const { child } = watched(t, 'exited_agent', { delayMs: 40 });
    child.exitCode = 1;
    logoutAgent('exited_agent'); // what the agent process does when its child exits
    await sleep(80);
    assert.deepEqual(child.signals, []);
});

test('an agent with a new process is left alone', async t => {
    const { child, processes } = watched(t, 'restarted_agent', { delayMs: 40 });
    processes.restarted_agent = fakeAgentProcess();
    await sleep(80);
    assert.deepEqual(child.signals, []);
    assert.deepEqual(processes.restarted_agent.process.signals, []);
});

test('an agent registered again is left alone', async t => {
    const { child } = watched(t, 'replaced_agent', { delayMs: 40 });
    registerAgent({ profile: { name: 'replaced_agent' } }, 3000, 'token-replaced_agent');
    await sleep(80);
    assert.deepEqual(child.signals, []);
});

test('an agent being stopped is left alone', async t => {
    const { agentProcess, child } = watched(t, 'stopping_agent', { delayMs: 40 });
    agentProcess.stopping = true;
    await sleep(80);
    assert.deepEqual(child.signals, []);
});

test('an agent that reconnects in time is left alone', async t => {
    delete process.env.MINDCRAFT_CONTROL_TOKEN;
    delete process.env.MINDCRAFT_BIND_HOST;
    const server = createMindServer(false, 0);
    await once(server, 'listening');
    const { child } = watched(t, 'returning_agent', { delayMs: 150 });
    const client = io(`http://127.0.0.1:${server.address().port}`,
        { transports: ['websocket'], auth: { agentToken: 'token-returning_agent' } });
    try {
        await once(client, 'connect');
        client.emit('connect-agent-process', 'returning_agent');
        await sleep(250);
        assert.deepEqual(child.signals, []);
    } finally {
        client.close();
        server.close();
    }
});

test('a stopped agent is not restarted, whatever its exit code', () => {
    const agentProcess = new AgentProcess('stopped_agent', 0, 'token');
    assert.equal(agentProcess.restartsAfter(1, null), true, 'a crash restarts');
    assert.equal(agentProcess.restartsAfter(null, 'SIGKILL'), true, 'a kill by the watchdog restarts');
    assert.equal(agentProcess.restartsAfter(0, null), false);
    assert.equal(agentProcess.restartsAfter(null, 'SIGINT'), false);
    agentProcess.stopping = true;
    assert.equal(agentProcess.restartsAfter(1, null), false);
    assert.equal(agentProcess.restartsAfter(null, 'SIGKILL'), false);
});
