// Something done between two actions of the bot's (`betweenActions`), for a change that must not come in the middle of
// one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ActionManager } from '../src/agent/action_manager.js';

console.error = () => {};
const later = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));
function runner() {
    const bot = Object.assign(new EventEmitter(), { output: '' });
    const agent = { bot, clearBotLogs() {}, requestInterrupt() {} };
    return Object.assign(agent, { actions: new ActionManager(agent) });
}

test('with nothing running it is done at once', async () => {
    const { actions } = runner();
    let done = false;
    const waited = actions.betweenActions(() => { done = true; return 'answer'; });
    assert.equal(done, true);
    assert.equal(await waited, 'answer');
});

test('it waits for the action under way, and is done before anyone hears that the bot is idle', async () => {
    const { actions, bot } = runner();
    const seen = [];
    bot.on('idle', () => seen.push('idle'));
    let finish;
    const action = actions.runAction('action:dig', () => new Promise(resolve => { finish = resolve; }));
    await later();
    const between = actions.betweenActions(() => seen.push('between'));
    await later();
    assert.deepEqual(seen, []);
    finish();
    await Promise.all([action, between]);
    assert.deepEqual(seen, ['between', 'idle']);
});

test('it does not come between an action and the one already about to take its place', async () => {
    const { actions } = runner();
    const seen = [];
    let finish;
    const first = actions.runAction('action:dig', () => new Promise(() => {}));
    await later();
    const between = actions.betweenActions(() => seen.push(`between, ${actions.executing ? 'running' : 'not running'}`));
    const second = actions.runAction('action:walk', async () => { seen.push('walk'); await new Promise(resolve => { finish = resolve; }); });
    await first;
    await later();
    assert.deepEqual(seen, ['walk']);
    finish();
    await Promise.all([second, between]);
    assert.deepEqual(seen, ['walk', 'between, not running']);
});

test('an action that is taken up again by itself is stopped for it, as a mode stops one', async () => {
    const { actions, bot } = runner();
    const seen = [];
    bot.on('idle', () => { seen.push('idle'); void actions.resumeAction(); });
    const follow = () => { seen.push('follow'); return new Promise(() => {}); };
    void actions.runAction('action:followPlayer', follow, { timeout: -1, resume: true });
    await later();
    await actions.betweenActions(() => seen.push('between'));
    await later();
    assert.deepEqual(seen, ['follow', 'between', 'idle', 'follow']);
    await actions.stop();
});

test('the bot is not called idle when another action has begun by the time the follow was stopped', async () => {
    const { actions, bot } = runner();
    const seen = [];
    bot.on('idle', () => seen.push(actions.executing ? 'idle while busy' : 'idle'));
    void actions.runAction('action:followPlayer', () => new Promise(() => {}), { timeout: -1, resume: true });
    await later();
    const between = actions.betweenActions(() => {}, { within: 50 });
    void actions.runAction('action:dig', () => new Promise(() => {}));
    await between;
    await later();
    assert.deepEqual(seen, []);
    await actions.stop();
});

test('a stop makes room for it, and so does a start that was called off', async () => {
    const { actions } = runner();
    const seen = [];
    void actions.runAction('action:dig', () => new Promise(() => {}));
    await later();
    const between = actions.betweenActions(() => seen.push('after the stop'));
    await actions.stop();
    await Promise.race([between, later(50)]);
    assert.deepEqual(seen, ['after the stop']);

    void actions.runAction('action:dig', () => new Promise(() => {}));
    await later();
    const called_off = actions.runAction('action:walk', async () => {});
    const again = actions.betweenActions(() => seen.push('after the start called off'));
    await actions.stop();
    await called_off;
    await Promise.race([again, later(50)]);
    assert.deepEqual(seen.slice(1), ['after the start called off']);
});

test('it waits a while for an action that does not end, and is then done in the middle of it', async () => {
    const { actions } = runner();
    const seen = [];
    void actions.runAction('action:stay', () => new Promise(() => {}));
    await later();
    await actions.betweenActions(() => seen.push(`between, ${actions.currentActionLabel} goes on`), { within: 30 });
    assert.deepEqual(seen, ['between, action:stay goes on']);
    await actions.stop();
    assert.equal(seen.length, 1, 'once');
});

test('what goes wrong in it is told to whoever asked, and the bot goes on', async () => {
    const { actions } = runner();
    await assert.rejects(actions.betweenActions(() => { throw new Error('no'); }), /no/);
    let finish;
    const action = actions.runAction('action:dig', () => new Promise(resolve => { finish = resolve; }));
    await later();
    const between = actions.betweenActions(() => { throw new Error('not then either'); });
    finish();
    await assert.rejects(between, /not then either/);
    assert.equal((await action).status, 'ok');
});
