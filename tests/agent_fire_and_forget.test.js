// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';
import rootSettings from '../settings.js';
import { Agent } from '../src/agent/agent.js';
import { setSettings } from '../src/agent/settings.js';

// Fire-and-forget operations (routing a response, saving history) must not take the
// process down when they reject: an un-awaited rejection is an unhandled rejection on
// Node's default settings, which terminates the agent. These exercise the paths that
// used to call them bare and check a failure is absorbed rather than crashing.
function agentWithFailingHistory() {
    const agent = new Agent();
    const events = [];
    agent.history = {
        add: async () => { events.push('add'); },
        save: () => Promise.reject(new Error('disk is full')),
        getHistory: () => [],
    };
    agent.routeResponse = async () => Promise.reject(new Error('chat failed'));
    agent.self_prompter = { handleUserPromptedCmd: () => {}, isStopped: () => true };
    agent.bot = { modes: { behavior_log: '', flushBehaviorLog: () => '' }, interrupt_code: false, username: 'bot', players: {} };
    agent.actions = { stop: async () => {}, cancelResume: () => {}, executing: false, waitingToStart: false };
    return { agent, events };
}

test('a history save that fails does not crash the agent', async () => {
    const { agent, events } = agentWithFailingHistory();
    // storeMessage saves history fire-and-forget; a rejecting save must be absorbed.
    await agent.storeMessage('system', 'a note');
    assert.ok(events.includes('add'), 'the turn was still recorded');
    // Give the rejected promise a tick to settle; if it were unhandled the process would
    // already have thrown, so reaching here means it was caught.
    await new Promise(resolve => setImmediate(resolve));
});

test('a response route that fails does not crash the agent', async () => {
    const { agent } = agentWithFailingHistory();
    agent.routeResponse = async () => Promise.reject(new Error('chat failed'));
    agent.cancelWaitingAnswer = () => {};
    agent.agentSystem = null;
    // runUserCommand fire-and-forgets the "used !command" response; a rejecting route
    // must be absorbed rather than becoming an unhandled rejection.
    await agent.runUserCommand('steve', '!help', async () => 'ok');
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
});

// The fire-and-forget wrapper must absorb a *synchronous* throw from the operation,
// not just an async rejection.
test('a history save that throws synchronously does not crash the agent', async () => {
    const agent = new Agent();
    const events = [];
    agent.history = {
        add: async () => { events.push('add'); },
        // Synchronous throw (e.g. a bad path, a stub that throws before returning a promise).
        save: () => { throw new Error('disk is on fire'); },
        getHistory: () => [],
    };
    agent.self_prompter = { handleUserPromptedCmd: () => {}, isStopped: () => true };
    agent.bot = { modes: { behavior_log: '', flushBehaviorLog: () => '' }, interrupt_code: false, username: 'bot', players: {} };
    agent.actions = { stop: async () => {}, cancelResume: () => {}, executing: false, waitingToStart: false };
    await agent.storeMessage('system', 'a note');
    assert.ok(events.includes('add'), 'the turn was still recorded');
    await new Promise(resolve => setImmediate(resolve));
});

// The real routeResponse and openChat, with a chat that throws. routeResponse does not wait for openChat, so
// wrapping its callers alone would leave this rejection unhandled.
test('a chat that throws does not crash the agent', async () => {
    setSettings({ ...rootSettings, language: 'en', only_chat_with: [], chat_ingame: true });
    const agent = new Agent();
    agent.name = 'Andy';
    let tried = 0;
    agent.bot = { chat: () => { tried++; throw new Error('chat failed'); } };
    const unhandled = [];
    const onUnhandled = error => unhandled.push(error);
    process.on('unhandledRejection', onUnhandled);
    try {
        await agent.routeResponse('steve', 'hello');
        await agent.openChat('hello again');
        await new Promise(resolve => setTimeout(resolve, 20));
    } finally {
        process.off('unhandledRejection', onUnhandled);
    }
    assert.equal(tried, 2, 'both messages reached the chat');
    assert.deepEqual(unhandled, []);
});

test('cleanKill has saved the history by the time the exit starts, and a failed save does not stop it', async () => {
    for (const fails of [false, true]) {
        const agent = new Agent();
        const events = [];
        agent.name = 'Andy';
        agent.bot = { chat() {} };
        agent.history = { add() {}, save: async () => { events.push('save'); if (fails) throw new Error('disk is full'); } };
        agent.exit = async code => { events.push(`exit ${code}`); };
        // Not exit code 0: a cleanKill that ended this process itself would then pass for a test that passed.
        await agent.cleanKill('Stopped.', 1);
        assert.deepEqual(events, ['save', 'exit 1']);
    }
});
