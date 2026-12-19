// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { Agent } from '../src/agent/agent.js';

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
