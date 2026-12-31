import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
    AgentProcess,
    getAgentRestartDelay,
    MAX_AGENT_RESTART_ATTEMPTS,
} from '../src/process/agent_process.js';

function fakeChild(pid = 1234) {
    const child = new EventEmitter();
    Object.assign(child, {
        pid,
        stdout: null,
        stderr: null,
        exitCode: null,
        signalCode: null,
        signals: [],
        kill(signal) { this.signals.push(signal); return true; },
    });
    return child;
}

function makeAgent() {
    const children = [];
    const logoutCalls = [];
    const watchdogCalls = [];
    const agent = new AgentProcess(`restart_test_${process.pid}_${Date.now()}`, 0, 'process-token');
    agent.spawnProcess = () => {
        const child = fakeChild();
        children.push(child);
        return child;
    };
    agent.pipeOutput = () => {};
    agent.startWatchdog = (...args) => watchdogCalls.push(args);
    agent.logoutAgent = (...args) => logoutCalls.push(args);
    return { agent, children, logoutCalls, watchdogCalls };
}

function exit(child, code = 1, signal = null) {
    child.exitCode = code;
    child.signalCode = signal;
    child.emit('exit', code, signal);
}

test('restart delay grows exponentially and is capped at ten seconds', () => {
    assert.deepEqual(
        [1, 2, 3, 4, 5, 6].map(getAgentRestartDelay),
        [1000, 2000, 4000, 8000, 10000, 10000],
    );
    assert.equal(MAX_AGENT_RESTART_ATTEMPTS, 5);
    assert.throws(() => getAgentRestartDelay(0), /positive integer/);
    assert.throws(() => getAgentRestartDelay(1.5), /positive integer/);
});

test('the real process exit path waits for each increasing restart delay', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { agent, children, logoutCalls, watchdogCalls } = makeAgent();
    agent.start();

    exit(children[0]);
    assert.equal(agent.restartAttempts, 1);
    assert.equal(children.length, 1, 'the restart is scheduled, not immediate');
    assert.equal(watchdogCalls.length, 1, 'the injected watchdog is used for the process');
    assert.deepEqual(logoutCalls, [[agent.name, 'process-token']]);
    t.mock.timers.tick(999);
    assert.equal(children.length, 1);
    t.mock.timers.tick(1);
    assert.equal(children.length, 2);

    exit(children[1]);
    t.mock.timers.tick(1999);
    assert.equal(children.length, 2);
    t.mock.timers.tick(1);
    assert.equal(children.length, 3);

    exit(children[2], 0);
    assert.equal(agent.restartTimer, null, 'a clean exit does not schedule a restart');
});

test('automatic restarts stop after five attempts', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { agent, children } = makeAgent();
    agent.start();

    for (let attempt = 1; attempt <= MAX_AGENT_RESTART_ATTEMPTS; attempt++) {
        exit(children[attempt - 1]);
        assert.equal(agent.restartAttempts, attempt);
        t.mock.timers.tick(getAgentRestartDelay(attempt));
        assert.equal(children.length, attempt + 1);
    }

    exit(children.at(-1));
    assert.equal(agent.restartAttempts, MAX_AGENT_RESTART_ATTEMPTS);
    assert.equal(agent.restartTimer, null, 'the sixth crash is not restarted');
    t.mock.timers.tick(60_000);
    assert.equal(children.length, MAX_AGENT_RESTART_ATTEMPTS + 1);
});

test('a process stable for a minute resets the retry budget', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const { agent, children } = makeAgent();
    agent.start();
    exit(children[0]);
    t.mock.timers.tick(1000);
    assert.equal(children.length, 2);
    t.mock.timers.tick(60_000);

    exit(children[1]);
    assert.equal(agent.restartAttempts, 1, 'the stable process gets a fresh first retry');
    assert.ok(agent.restartTimer);
    agent.stop();
});

test('stop cancels a pending automatic restart', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { agent, children } = makeAgent();
    agent.start();
    exit(children[0]);
    assert.ok(agent.restartTimer);

    agent.stop();
    assert.equal(agent.restartTimer, null);
    t.mock.timers.tick(10_000);
    assert.equal(children.length, 1);
});

test('stopAndWait cancels a pending automatic restart after the process has exited', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { agent, children } = makeAgent();
    agent.start();
    exit(children[0]);
    assert.ok(agent.restartTimer);

    await agent.stopAndWait();
    assert.equal(agent.restartTimer, null);
    t.mock.timers.tick(10_000);
    assert.equal(children.length, 1);
});

test('forceRestart cancels a pending retry and starts a fresh retry budget', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { agent, children } = makeAgent();
    agent.start();
    exit(children[0]);
    assert.ok(agent.restartTimer);

    agent.forceRestart();
    assert.equal(agent.restartTimer, null);
    assert.equal(agent.restartAttempts, 0);
    assert.equal(children.length, 2, 'an explicit restart starts immediately');
    t.mock.timers.tick(10_000);
    assert.equal(children.length, 2);
});

test('a manual restart after giving up gets a new retry budget', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { agent, children } = makeAgent();
    agent.start();
    for (let attempt = 1; attempt <= MAX_AGENT_RESTART_ATTEMPTS; attempt++) {
        exit(children[attempt - 1]);
        t.mock.timers.tick(getAgentRestartDelay(attempt));
    }
    exit(children.at(-1));
    assert.equal(agent.restartTimer, null);

    agent.forceRestart();
    assert.equal(agent.restartAttempts, 0);
    assert.equal(children.length, MAX_AGENT_RESTART_ATTEMPTS + 2);
    exit(children.at(-1));
    assert.equal(agent.restartAttempts, 1, 'the next crash starts again at attempt one');
});

test('a failed spawn enters the same bounded restart policy exactly once', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { agent, children } = makeAgent();
    agent.start();
    const spawnError = new Error('spawn failed');
    children[0].pid = undefined;
    children[0].emit('error', spawnError);
    assert.equal(agent.running, false);
    assert.equal(agent.restartAttempts, 1);
    assert.ok(agent.restartTimer);
    children[0].emit('exit', null, null);
    assert.equal(agent.restartAttempts, 1, 'a later exit notification does not count twice');
});


test('an active UI forceRestart stops the old process and starts a fresh retry budget', () => {
    const { agent, children } = makeAgent();
    agent.start();
    agent.restartAttempts = MAX_AGENT_RESTART_ATTEMPTS;

    agent.forceRestart();
    assert.equal(agent.restartRequested, true);
    assert.deepEqual(children[0].signals, ['SIGINT']);
    assert.equal(children.length, 1, 'the replacement waits for the old process to exit');

    exit(children[0], null, 'SIGINT');
    assert.equal(children.length, 2, 'the requested restart starts immediately after exit');
    assert.equal(agent.restartAttempts, 0);
    assert.equal(agent.restartRequested, false);
    assert.equal(agent.running, true);
});

test('a process killed after an explicit stop is not automatically restarted', () => {
    const { agent, children } = makeAgent();
    agent.start();

    agent.stop();
    assert.deepEqual(children[0].signals, ['SIGINT']);
    exit(children[0], null, 'SIGKILL');

    assert.equal(children.length, 1);
    assert.equal(agent.restartTimer, null);
    assert.equal(agent.running, false);
});

test('an automatic restart waits for what must be found first, and a stop meanwhile calls it off', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { agent, children } = makeAgent();
    const settle = () => new Promise(resolve => setImmediate(resolve));
    let found;
    agent.beforeRestart = () => new Promise((resolve, reject) => { found = { resolve, reject }; });
    agent.start();
    exit(children[0]);
    t.mock.timers.tick(1000);
    assert.equal(children.length, 1, 'the server is being looked for');
    found.resolve();
    await settle();
    assert.equal(children.length, 2);

    exit(children[1]);
    t.mock.timers.tick(2000);
    found.reject(new Error('nobody answers'));
    await settle();
    assert.equal(children.length, 3, 'one not found is tried as it is set');

    exit(children[2]);
    t.mock.timers.tick(4000);
    agent.stop();
    found.resolve();
    await settle();
    assert.equal(children.length, 3);
});
