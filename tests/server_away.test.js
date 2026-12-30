// A Minecraft server that is away: what counts as one, and how long a bot waits for it. A bot that crashes, or that
// the server turned away for good, is given up on after a few tries (agent_process_restart.test.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Agent } from '../src/agent/agent.js';
import { AgentProcess } from '../src/process/agent_process.js';
import { SERVER_AWAY } from '../src/process/exit_codes.js';

const TRIES = [1, 2, 4, 8, 10, 30, 60, 120, 240, 300, 300]; // seconds before each

/** An AgentProcess whose processes are stand-ins. `end(code)` ends the one that runs, `wait(s)` lets time pass. */
function standIn(t) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const said = [];
    for (const method of ['log', 'error']) t.mock.method(console, method, text => said.push(text));
    const agent = new AgentProcess('Andy', 0, 'token'), starts = [];
    Object.assign(agent, { pipeOutput() {}, startWatchdog() {}, logoutAgent() {} });
    let child;
    agent.spawnProcess = (_node, args) => {
        starts.push(args);
        child = Object.assign(new EventEmitter(), { pid: 1, exitCode: null, signalCode: null, kill() {} });
        return child;
    };
    return {
        agent, starts, said,
        end(code) { child.exitCode = code; child.emit('exit', code, null); },
        wait: seconds => t.mock.timers.tick(seconds * 1000),
    };
}

/** Has every try find the server away until no other is made. Returns the seconds before each. */
function waitsUntilItGivesUp({ starts, end, wait }) {
    const waits = [];
    for (let tries = starts.length; tries < 100; tries++) {
        end(SERVER_AWAY);
        let seconds = 0;
        for (; starts.length === tries && seconds < 1000; seconds++) wait(1);
        if (starts.length === tries) return waits;
        waits.push(seconds);
    }
    assert.fail('it never gave up');
}
const sum = numbers => numbers.reduce((total, number) => total + number, 0);

test('a server that is away is tried for an hour, less and less often, and then no more', t => {
    const stage = standIn(t);
    stage.agent.start();
    const waits = waitsUntilItGivesUp(stage);
    assert.deepEqual(waits.slice(0, TRIES.length), TRIES);
    assert.ok(waits.slice(TRIES.length, -1).every(seconds => seconds === 300), waits.join());
    assert.equal(sum(waits), 3600, 'the last try is made on the hour');
    assert.match(stage.said.at(-1), /Andy could not join its Minecraft server for 60 minutes; giving up/);

    stage.agent.forceRestart(); // started again by hand, it has an hour again
    assert.equal(sum(waitsUntilItGivesUp(stage)), 3600);
});

test('the hour starts anew once the bot was in the game', t => {
    const stage = standIn(t), { agent, end, wait } = stage;
    agent.start();
    for (const seconds of TRIES) { end(SERVER_AWAY); wait(seconds); }
    wait(120);
    end(1); // it joined, and the server went away under it
    wait(1);
    assert.equal(sum(waitsUntilItGivesUp(stage)), 3600);
});

test('a stop ends the wait', t => {
    const { agent, starts, end, wait } = standIn(t);
    agent.start();
    for (const seconds of TRIES) { end(SERVER_AWAY); wait(seconds); }
    end(SERVER_AWAY);
    agent.stop();
    wait(1000);
    assert.equal(starts.length, TRIES.length + 1);
});

test('a bot that crashes is given up on, however often its server is away in between', t => {
    const { agent, starts, said, end, wait } = standIn(t);
    agent.start();
    for (const seconds of TRIES.slice(0, 5)) {
        end(1);
        wait(seconds);
        end(SERVER_AWAY);
        wait(1);
    }
    const tries = starts.length;
    end(1);
    wait(1000);
    assert.equal(starts.length, tries);
    assert.match(said.at(-1), /failed 5 automatic restarts; giving up/);
});

test('a start that never reached the server is made again as it was asked for', t => {
    const { agent, starts, end, wait } = standIn(t);
    agent.start(false, 'Build a house.', 3, 'It is spring.');
    for (const seconds of TRIES.slice(0, 3)) { end(SERVER_AWAY); wait(seconds); }
    assert.deepEqual(starts[3], starts[0]);
    end(1);
    wait(1);
    assert.ok(starts[4].includes('Agent process restarted.'));
});

test('a bot tells a server that is away from one that turned it away', async t => {
    t.mock.method(console, 'error', () => {});
    /** The code an agent exits with when it is disconnected like this. */
    const exitCode = async (event, reason, state = {}) => {
        const agent = Object.assign(new Agent(), { name: 'Andy', ...state });
        const codes = [];
        agent.exit = code => { codes.push(code); };
        await agent.onDisconnect(event, reason);
        assert.equal(codes.length, 1);
        return codes[0];
    };
    const failed = (message, code) => Object.assign(new Error(message), { code });

    for (const error of [failed('connect ECONNREFUSED 127.0.0.1:25565'), failed('connect ETIMEDOUT 192.0.2.1:25565'), failed('connect EHOSTUNREACH 192.0.2.1:25565'),
        failed('getaddrinfo ENOTFOUND mc.example.com'), failed('getaddrinfo EAI_AGAIN mc.example.com'), failed('read ECONNRESET'), failed('write EPIPE'),
        failed('', 'ECONNREFUSED')]) // a name with more than one address, as "localhost" often is
        assert.equal(await exitCode('Disconnected', 'socketClosed', { connection_error: error }), SERVER_AWAY, error.message || error.code);
    for (const reason of ['socketClosed', 'Server closed', { translate: 'multiplayer.disconnect.server_shutdown' }, { translate: 'multiplayer.disconnect.server_full' }])
        assert.equal(await exitCode('Kicked', reason), SERVER_AWAY, JSON.stringify(reason));

    for (const reason of ['You are banned from this server', { translate: 'multiplayer.disconnect.not_whitelisted' }, { translate: 'multiplayer.disconnect.incompatible', with: ['26.1.2'] }, 'Bye for now'])
        assert.equal(await exitCode('Kicked', reason), 1, JSON.stringify(reason));
    assert.equal(await exitCode('Disconnected', 'socketClosed', { connection_error: failed('This server is version 1.20.4') }), 1);
    // A server that goes away under a bot in the game is found to be away by the next try.
    assert.equal(await exitCode('Disconnected', 'socketClosed', { joined: true }), 1);
});
