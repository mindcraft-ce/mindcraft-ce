// A command given while self_preservation or a fight runs waits for the mode to finish, then takes over. The
// mode's action ends without being interrupted, but the model already has its next command on the way: telling
// it then that its earlier action was interrupted only makes it answer with that action again, over the command
// that is starting.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ActionManager } from '../src/agent/action_manager.js';
import { execute } from '../src/agent/modes.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Waits until something is so, or gives up after a second, for the check that follows to say what is wrong. */
const until = async done => { for (const end = Date.now() + 1000; !done() && Date.now() < end;) await wait(2); };

function setup(t) {
    t.mock.method(console, 'log', () => {});
    const bot = new EventEmitter();
    Object.assign(bot, {
        output: '', interrupt_code: false, health: 20,
        modes: { unPauseAll() {}, flushBehaviorLog: () => '' },
        clearControlStates() {}, pathfinder: { stop() {} },
    });
    const messages = [];
    const agent = {
        bot,
        clearBotLogs() { bot.output = ''; bot.interrupt_code = false; },
        requestInterrupt() { bot.interrupt_code = true; },
        handleMessage: (source, message) => { messages.push(message); },
    };
    agent.actions = new ActionManager(agent);
    return { agent, bot, messages };
}

test('a mode that ends while a command waits to start does not re-prompt the model', async t => {
    const { agent, messages } = setup(t);
    agent.actions.runAction('action:collectBlocks', () => new Promise(() => {}), { timeout: 0 });
    await tick();
    let surface;
    const mode = execute({ name: 'self_preservation' }, agent, () => new Promise(resolve => { surface = resolve; }));
    await until(() => surface);
    assert.equal(agent.actions.currentActionLabel, 'mode:self_preservation');

    const ran = [];
    const command = agent.actions.runAction('action:goToPlayer', () => { ran.push('goToPlayer'); return true; }, { timeout: 0 });
    await until(() => agent.actions.waitingOn);
    assert.equal(agent.actions.waitingOn, 'self_preservation', 'the command waits for the mode');
    surface();
    await Promise.all([mode, command]);
    assert.deepEqual(ran, ['goToPlayer']);
    assert.deepEqual(messages, [], 'the model is not told about the interruption while its command starts');
    assert.equal(agent.actions.waitingToStart, false);
});

test('a mode that interrupted an action still re-prompts the model when nothing waits to start', async t => {
    const { agent, messages } = setup(t);
    agent.actions.runAction('action:collectBlocks', () => new Promise(() => {}), { timeout: 0 });
    await tick();
    await execute({ name: 'self_preservation' }, agent, async () => {});
    assert.equal(messages.length, 1);
    assert.match(messages[0], /'action:collectBlocks' was interrupted by self_preservation/);
});

test('a re-prompt that fails is logged, not left to end the process', async t => {
    const { agent } = setup(t);
    const logged = t.mock.method(console, 'error', () => {});
    agent.handleMessage = () => Promise.reject(new Error('disk is full'));
    agent.actions.runAction('action:collectBlocks', () => new Promise(() => {}), { timeout: 0 });
    await tick();
    await execute({ name: 'self_preservation' }, agent, async () => {});
    await tick(); // an unhandled rejection fails the test here
    assert.match(logged.mock.calls.map(call => call.arguments.join(' ')).join('\n'), /disk is full/);
});
