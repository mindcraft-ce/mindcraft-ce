// SPDX-License-Identifier: CC0-1.0
// An action's time limit holds for code that never waits. Such code keeps the action's timer from firing, so the
// action also keeps its deadline: past it, `bot.interrupt_code` reads true inside the action, and the action is
// reported as timed out however it ends.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ActionManager } from '../src/agent/action_manager.js';
import { guardBotActions } from '../src/agent/action_context.js';

function manager() {
    const bot = Object.assign(new EventEmitter(), { output: '', interrupt_code: false });
    guardBotActions(bot);
    const agent = { bot, clearBotLogs: () => { bot.output = ''; bot.interrupt_code = false; },
        requestInterrupt: () => { bot.interrupt_code = true; } };
    return { bot, actions: new ActionManager(agent) };
}

// Holds the thread, as a loop with no await does, until `stop()` is true or `limitMs` has passed.
function spin(stop, limitMs = 5000) {
    const started = Date.now();
    while (!stop()) if (Date.now() - started > limitMs) return 'gave up';
    return 'stopped';
}

const LIMIT = 0.001; // minutes: 60 ms

test('code that never waits sees interrupt_code turn true at the deadline', async () => {
    const { bot, actions } = manager();
    let seen;
    const result = await actions.runAction('spin', async () => { seen = spin(() => bot.interrupt_code); }, { timeout: LIMIT });
    assert.equal(seen, 'stopped');
    assert.equal(result.timedout, true);
    assert.equal(result.success, false);
    assert.equal(result.code, 'timeout');
    assert.match(result.message, /timed out/);
});

test('an error thrown on seeing the deadline is reported as the time-out', async () => {
    const { bot, actions } = manager();
    const quiet = console.error;
    console.error = () => {};
    try {
        const result = await actions.runAction('spin', async () => {
            spin(() => bot.interrupt_code);
            throw new Error('Code interrupted.');
        }, { timeout: LIMIT });
        assert.equal(result.timedout, true);
        assert.equal(result.status, 'failed');
        assert.match(result.message, /timed out/);
    } finally {
        console.error = quiet;
    }
});

test('an action that holds the thread past its deadline and then returns is timed out', async () => {
    const { actions } = manager();
    const result = await actions.runAction('busy', async () => {
        const until = Date.now() + 120;
        spin(() => Date.now() >= until);
        return true;
    }, { timeout: LIMIT });
    assert.equal(result.timedout, true);
    assert.equal(result.success, false);
});

test('without a limit, or before the deadline, interrupt_code stays false', async () => {
    const { bot, actions } = manager();
    let during;
    const free = await actions.runAction('free', async () => {
        const until = Date.now() + 80;
        spin(() => Date.now() >= until);
        during = bot.interrupt_code;
    }, { timeout: 0 });
    assert.equal(during, false);
    assert.equal(free.timedout, false);
    assert.equal(free.success, true);

    const early = await actions.runAction('early', async () => { during = bot.interrupt_code; }, { timeout: 1 });
    assert.equal(during, false);
    assert.equal(early.success, true);
});

test('a past deadline is read only inside its own action', async () => {
    const { bot, actions } = manager();
    await actions.runAction('spin', async () => { spin(() => bot.interrupt_code); }, { timeout: LIMIT });
    let next;
    const result = await actions.runAction('next', async () => { next = bot.interrupt_code; }, { timeout: 1 });
    assert.equal(next, false, 'a new action starts with its own deadline');
    assert.equal(result.success, true);
});
