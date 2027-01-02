// An action that is cut short says so in its result: what asked for the stop and why, and what it had got done
// until then. What it says after that is not part of the next action's result.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ActionManager } from '../src/agent/action_manager.js';
import { guardBotActions } from '../src/agent/action_context.js';
import { log } from '../src/agent/library/skills.js';
import { execute, inTurnOf, say } from '../src/agent/modes.js';

const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(t) {
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'debug', () => {});
    const bot = Object.assign(new EventEmitter(), { output: '', interrupt_code: false, isAlive: true, health: 20,
        modes: { behavior_log: '', unPauseAll() {}, flushBehaviorLog: () => '' } });
    guardBotActions(bot);
    const agent = { bot, shut_up: true, handleMessage: () => Promise.resolve(),
        clearBotLogs() { bot.output = ''; bot.interrupt_code = false; }, requestInterrupt() { bot.interrupt_code = true; } };
    agent.actions = new ActionManager(agent);
    // with no time limit, whose timer would hold up the end of a test that failed
    const start = (label, fn) => agent.actions.runAction(label, fn, { timeout: 0 });
    return { bot, agent, actions: agent.actions, start };
}
/** An action that says something and then goes on until it is stopped. */
const hunting = bot => async () => { log(bot, 'Successfully killed cow.'); await new Promise(() => {}); };

test('a mode that cuts an action short is named in its result, with what it said and what was done before', async t => {
    const { bot, agent, start } = setup(t);
    const hunt = start('action:attack', hunting(bot));
    await tick();
    const mode = { name: 'self_preservation', active: false };
    await inTurnOf(mode.name, async () => {
        say(agent, 'Hurt. Eating to heal.');
        await execute(mode, agent, async () => {});
    });
    const result = await hunt;
    assert.equal(result.status, 'cancelled');
    assert.equal(result.code, 'interrupted');
    assert.equal(result.message, 'Stopped by self_preservation: Hurt. Eating to heal.\nBefore that: Successfully killed cow.');
});

test('a mode that said nothing is named all the same, and an action with nothing done says no more', async t => {
    const { agent, start } = setup(t);
    const walk = start('action:goToPlayer', () => new Promise(() => {}));
    await tick();
    await execute({ name: 'self_defense', active: false }, agent, async () => {});
    assert.equal((await walk).message, 'Stopped by self_defense.');
});

test('what a mode said at an earlier turn is not given as its reason', async t => {
    const { agent, start } = setup(t);
    const mode = { name: 'self_defense', active: false };
    inTurnOf(mode.name, () => say(agent, 'Fighting zombie!'));
    const walk = start('action:goToPlayer', () => new Promise(() => {}));
    await tick();
    await inTurnOf(mode.name, () => execute(mode, agent, async () => {}));
    assert.equal((await walk).message, 'Stopped by self_defense.');
});

test('a command that takes over is named, and so is a stop that says what it is for', async t => {
    const { bot, actions, start } = setup(t);
    const first = start('action:attack', hunting(bot));
    await tick();
    const second = start('action:goToPlayer', () => new Promise(() => {}));
    assert.equal((await first).message, 'Stopped to do goToPlayer instead.\nBefore that: Successfully killed cow.');
    while (actions.currentActionLabel !== 'action:goToPlayer') await tick();
    await actions.stop('Stopped: you died.');
    assert.equal((await second).message, 'Stopped: you died.');
    const third = start('action:attack', () => new Promise(() => {}));
    await tick();
    await actions.stop();
    assert.equal((await third).message, 'Action cancelled');
});

test('an action that ran out of time says what it had done', async t => {
    const { bot, actions } = setup(t);
    const result = await actions.runAction('action:attack', hunting(bot), { timeout: 0.0005 });
    assert.equal(result.status, 'failed');
    assert.equal(result.code, 'timeout');
    assert.match(result.message, /^Action timed out after 0\.0005 minutes\nBefore that: Successfully killed cow\.$/);
});

test('what a stopped action says late, or puts back, is not in the next result', async t => {
    const { bot, start } = setup(t);
    let release;
    const old = start('old', async () => {
        log(bot, 'Old news.');
        const said = bot.output;
        try { await new Promise(resolve => { release = resolve; }); } finally {
            bot.output = said; // as a skill does that keeps what its steps said to itself
            bot.output += 'Late news.\n';
            log(bot, 'Later news.');
        }
    });
    await tick();
    let finish;
    const next = start('next', async () => { log(bot, 'New news.'); await new Promise(resolve => { finish = resolve; }); });
    assert.match((await old).message, /Before that: Old news\.$/);
    while (!finish) await tick();
    release();
    await tick();
    finish();
    assert.equal((await next).message, 'New news.\n');
});

test('an action begun from within a stopped one starts with nothing said', async t => {
    const { bot, actions, start } = setup(t);
    let next;
    const old = start('old', async () => {
        log(bot, 'Old news.');
        try { await new Promise((_, reject) => { bot.once('wake', () => reject(new Error('stopped'))); }); }
        catch { next = start('next', () => log(bot, 'New news.')); }
    });
    await tick();
    await actions.stop();
    await old;
    bot.output = 'Said between the two.\n';
    bot.emit('wake');
    await tick();
    assert.equal((await next).message, 'New news.\n');
});
