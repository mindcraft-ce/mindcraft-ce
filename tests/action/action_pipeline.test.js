// The action layer: every action the agent's runner starts goes through the action pipeline, where a module can
// refuse it (src/agent/action/points.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ActionManager } from '../../src/agent/action_manager.js';
import { ACTION } from '../../src/agent/action/points.js';
import { Refusal } from '../../src/agent/framework/index.js';
import { attach } from '../helpers/attach.js';

function agentWithRunner() {
    const bot = Object.assign(new EventEmitter(), { output: '', interrupt_code: false });
    const agent = { bot, clearBotLogs: () => { bot.output = ''; bot.interrupt_code = false; }, requestInterrupt: () => {} };
    agent.actions = new ActionManager(agent);
    return agent;
}

test('with nothing standing in it, an action is the runner\'s own work', async () => {
    const agent = agentWithRunner();
    const result = await agent.actions.runAction('action:test', async () => { agent.bot.output += 'dug 3'; });
    assert.deepEqual([result.status, result.message, result.success], ['ok', 'dug 3', true]);
});

test('a refused action is never started, and answers a blocked result with the reason', async () => {
    const agent = agentWithRunner();
    let broken = 'the bot is an operator';
    attach(agent, ctx => ctx.intercept(ACTION, 'guard', (next, ...args) => {
        if (broken) throw new Refusal(`Refused: ${broken}.`, { code: 'house_rule' });
        return next(...args);
    }));
    const started = [];
    agent.bot.on('action_start', ({ action }) => started.push(action));
    let ran = false;
    const refused = await agent.actions.runAction('action:test', async () => { ran = true; });
    assert.deepEqual(refused, { status: 'blocked', text: 'Refused: the bot is an operator.', code: 'house_rule', success: false,
        message: 'Refused: the bot is an operator.', interrupted: false, timedout: false });
    assert.equal(ran, false);
    assert.deepEqual(started, [], 'the runner never heard of it');

    broken = null;
    const allowed = await agent.actions.runAction('action:test', async () => { ran = true; });
    assert.equal(ran, true);
    assert.equal(allowed.status, 'ok');
});

test('a mode\'s action and a resumed one go the same way as a command\'s', async () => {
    const agent = agentWithRunner();
    const seen = [];
    attach(agent, ctx => ctx.intercept(ACTION, 'guard', (next, label, ...rest) => { seen.push(label); return next(label, ...rest); }));
    await agent.actions.runAction('mode:torch_placing', async () => {});
    await agent.actions.runAction('action:followPlayer', async () => {}, { resume: true });
    await agent.actions.resumeAction();
    assert.deepEqual(seen, ['mode:torch_placing', 'action:followPlayer', 'action:followPlayer']);
});

test('a refusal answers at once while a command waits for a mode, and the options reach the band', async () => {
    const agent = agentWithRunner();
    const options = [];
    attach(agent, ctx => ctx.intercept(ACTION, 'guard', (next, label, fn, opts) => {
        options.push([label, opts?.cutIn ?? null]);
        if (label === 'action:refused') throw new Refusal('Refused: not now.');
        return next(label, fn, opts);
    }));
    // self_preservation is saving the bot: a command waits for it (action_runtime.js, _waitForModes).
    let surfaced;
    const mode = agent.actions.runAction('mode:self_preservation', () => new Promise(resolve => { surfaced = resolve; }), { timeout: 0 });
    await new Promise(resolve => setImmediate(resolve));
    const waiting = agent.actions.runAction('action:goToPlayer', async () => true, { timeout: 0 });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(agent.actions.waitingOn, 'self_preservation', 'the command waits for the mode');
    const refused = await agent.actions.runAction('action:refused', async () => true, { timeout: 0, cutIn: true });
    assert.equal(refused.status, 'blocked', 'the guard answered before the wait');
    assert.equal(agent.actions.currentActionLabel, 'mode:self_preservation', 'and nothing was cut short');
    surfaced();
    assert.equal((await waiting).status, 'ok');
    await mode;
    assert.deepEqual(options, [['mode:self_preservation', null], ['action:goToPlayer', null], ['action:refused', true]]);
});
