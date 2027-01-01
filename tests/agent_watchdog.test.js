// An agent whose event loop is blocked loses its MindServer connection but never exits, so nothing
// restarts it. The MindServer's watchdog kills such a process once it has stayed away too long, and the
// agent's restart policy starts it again. Anything else that ends the wait (a reconnect, an exit, a
// replacement, a stop asked for) leaves the process alone. The watch also covers an agent that hangs
// before it connects at all, and a stop kills a process that doesn't end on its SIGINT.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io } from 'socket.io-client';
import { createMindServer, getServer, registerAgent, logoutAgent, startAgentWatchdog } from '../src/mindcraft/mindserver.js';
import * as mindcraft from '../src/mindcraft/mindcraft.js';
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
    logoutAgent('exited_agent', 'token-exited_agent'); // what the agent process does when its child exits
    await sleep(80);
    assert.deepEqual(child.signals, []);
});

test('a late exit of an old process does not log out the new agent of the same name', async t => {
    const { child } = watched(t, 'twin_agent', { delayMs: 40 });
    // the agent is created again under the same name while its old process is still alive (as a failed
    // session load's rollback can), and the old one exits only now
    registerAgent({ profile: { name: 'twin_agent' } }, 3000, 'token-twin_agent-new');
    const newer = fakeAgentProcess();
    startAgentWatchdog('twin_agent', { delayMs: 40, processOf: () => newer });
    logoutAgent('twin_agent', 'token-twin_agent');
    await sleep(80);
    assert.deepEqual(child.signals, []);
    assert.deepEqual(newer.process.signals, ['SIGKILL'], 'the new process is still watched');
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
    // The test ends the watchdog's wait itself, once the agent is back, so a slow machine can't end it first.
    const delayMs = 123_456;
    const realSetTimeout = globalThis.setTimeout;
    let endWait = null;
    t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
        const timer = realSetTimeout(fn, ms, ...args);
        if (ms === delayMs) endWait = fn;
        return timer;
    });
    const { child } = watched(t, 'returning_agent', { delayMs });
    assert.ok(endWait, 'the watchdog is waiting');
    const client = io(`http://127.0.0.1:${server.address().port}`,
        { transports: ['websocket'], auth: { agentToken: 'token-returning_agent' } });
    try {
        await once(client, 'connect');
        client.emit('connect-agent-process', 'returning_agent');
        // The server takes a client's messages in order, so once it answers this one it has taken that one.
        await new Promise(resolve => client.emit('get-settings', 'returning_agent', resolve));
        endWait();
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

// Agents started for real, by mindcraft.createAgent, with a module preloaded into the child that blocks its
// event loop before init_agent.js runs, as a hang would. NODE_OPTIONS reaches the child because the agent
// process passes its environment on.
const preload = code => `--import=data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
const BLOCK = 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);';
const HANGS = preload(BLOCK);
// A process with a SIGINT handler whose event loop is blocked never runs the handler, so it ignores the
// SIGINT. It says when its handler is in place, so the test doesn't stop it before then.
const HANGS_DEAF_TO_SIGINT = preload(`import { writeFileSync } from 'node:fs';
process.on('SIGINT', () => {});
writeFileSync(process.env.HUNG_AGENT_READY_FILE, '');
${BLOCK}`);
const POSIX_ONLY = { skip: process.platform === 'win32' && 'a Windows process cannot ignore a SIGINT sent to it' };

// Where the agents' Minecraft server would be, a listener that hangs up on every connection, so that a look for the
// server ends at once on every machine. A port nobody listens on doesn't promise that: some machines drop a connection
// to one instead of refusing it, and the look then takes its whole time limit.
const noMinecraft = createServer(socket => socket.destroy()).listen(0, '127.0.0.1');
await once(noMinecraft, 'listening');

let mindcraftStarted;
after(() => { getServer()?.close(); noMinecraft.close(); });

function hasExited(child) {
    return child.exitCode !== null || child.signalCode !== null;
}

// How the child ended (its signal, or else its code), or 'still running' if it hasn't within withinMs.
function exitOf(child, withinMs) {
    if (hasExited(child)) return Promise.resolve(child.signalCode ?? child.exitCode);
    return new Promise(resolve => {
        const timer = setTimeout(() => resolve('still running'), withinMs);
        child.once('exit', (code, signal) => { clearTimeout(timer); resolve(signal ?? code); });
    });
}

async function startHungAgent(t, name, nodeOptions, env = {}) {
    for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {});
    mindcraftStarted ??= mindcraft.init(false, 0, false);
    await mindcraftStarted;
    const vars = { NODE_OPTIONS: nodeOptions, ...env };
    const saved = Object.fromEntries(Object.keys(vars).map(key => [key, process.env[key]]));
    Object.assign(process.env, vars);
    try {
        // No Minecraft server answers there; the agent is started anyway, as it would be.
        await mindcraft.createAgent({ profile: { name }, host: '127.0.0.1', port: noMinecraft.address().port, minecraft_version: 'auto' });
    } finally {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
    const agentProcess = mindcraft.getAgentProcess(name);
    const child = agentProcess.process;
    t.after(() => {
        // Stopped for good. Started again after its kill, it would take the environment the next test sets for its own agent.
        agentProcess.stop();
        if (!hasExited(child)) child.kill('SIGKILL');
    });
    return { agentProcess, child };
}

async function startAgentDeafToSigint(t, name) {
    const readyFile = join(tmpdir(), `${name}-${process.pid}.ready`);
    t.after(() => rmSync(readyFile, { force: true }));
    const started = await startHungAgent(t, name, HANGS_DEAF_TO_SIGINT, { HUNG_AGENT_READY_FILE: readyFile });
    for (let i = 0; !existsSync(readyFile); i++) {
        if (i === 200 || hasExited(started.child)) throw new Error(`${name} did not get ready`);
        await sleep(25);
    }
    return started;
}

test('an agent that hangs before it connects is killed', async t => {
    const { child } = await startHungAgent(t, 'silent_agent', HANGS, { MINDCRAFT_AGENT_WATCHDOG_MS: '200' });
    assert.equal(await exitOf(child, 2000), 'SIGKILL');
});

test('a stopped agent that ignores the SIGINT is killed, and stays stopped', POSIX_ONLY, async t => {
    const { agentProcess, child } = await startAgentDeafToSigint(t, 'deaf_agent');
    agentProcess.stop_grace_ms = 200;
    const start = t.mock.method(agentProcess, 'start', () => {});
    // Long enough since the start that the restart policy would start the agent again if it didn't know
    // the agent was stopped.
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + 60000);
    mindcraft.stopAgent('deaf_agent');
    assert.equal(await exitOf(child, 2000), 'SIGKILL');
    assert.equal(start.mock.callCount(), 0);
});

test('a force restart of an agent that ignores the SIGINT kills it, then starts it once', POSIX_ONLY, async t => {
    const { agentProcess, child } = await startAgentDeafToSigint(t, 'stubborn_agent');
    agentProcess.stop_grace_ms = 200;
    const start = t.mock.method(agentProcess, 'start', () => {});
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + 60000);
    mindcraft.startAgent('stubborn_agent');
    assert.equal(await exitOf(child, 2000), 'SIGKILL');
    assert.deepEqual(start.mock.calls.map(call => call.arguments),
        [[true, 'Agent process restarted.', agentProcess.count_id]]);
});

test('a start while a stop is under way waits for the process to end', POSIX_ONLY, async t => {
    const { agentProcess, child } = await startAgentDeafToSigint(t, 'hasty_agent');
    agentProcess.stop_grace_ms = 200;
    const runningAtStart = [];
    t.mock.method(agentProcess, 'start', () => { runningAtStart.push(!hasExited(child)); });
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + 60000);
    mindcraft.stopAgent('hasty_agent');
    mindcraft.startAgent('hasty_agent');
    assert.equal(await exitOf(child, 2000), 'SIGKILL');
    assert.deepEqual(runningAtStart, [false]);
});

test('repeated restart requests launch only one replacement', POSIX_ONLY, async t => {
    const { agentProcess, child } = await startAgentDeafToSigint(t, 'repeated_restart');
    agentProcess.stop_grace_ms = 150;
    const start = t.mock.method(agentProcess, 'start', () => {});
    mindcraft.startAgent('repeated_restart');
    mindcraft.startAgent('repeated_restart');
    assert.equal(await exitOf(child, 2000), 'SIGKILL');
    assert.equal(start.mock.callCount(), 1);
});

test('a stop cancels a replacement still waiting for the old agent to exit', POSIX_ONLY, async t => {
    const { agentProcess, child } = await startAgentDeafToSigint(t, 'cancel_restart');
    agentProcess.stop_grace_ms = 150;
    const start = t.mock.method(agentProcess, 'start', () => {});
    mindcraft.startAgent('cancel_restart');
    mindcraft.stopAgent('cancel_restart');
    assert.equal(await exitOf(child, 2000), 'SIGKILL');
    assert.equal(start.mock.callCount(), 0);
});
