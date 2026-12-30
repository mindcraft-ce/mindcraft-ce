// The live log (src/agent/live_log/): a line for each thing the bot does as it happens, a call's line changed when its
// result comes, and never a key in it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { run, runAlone } from '../../src/agent/framework/index.js';
import { ACTION } from '../../src/agent/action/points.js';
import liveLog, { wakeIn } from '../../src/agent/live_log/index.js';
import { inTurnOf, modeSayingsOf, say } from '../../src/agent/modes.js';
import { agentAtWork, call, until } from '../helpers/brain_at_work.js';

/** An agent at work with its live log on. `lines` are as the MindServer would keep them; `sent` is each time one was sent. */
function logged(t, options, config = {}) {
    const work = agentAtWork(t, options);
    const lines = new Map(), sent = [];
    runAlone(liveLog, work.agent, { config: { live_log: true, ...config }, send: line => { sent.push({ ...line }); lines.set(line.id, { ...line }); } });
    return { ...work, sent, lines: () => [...lines.values()] };
}
const shown = lines => lines.map(line => [line.type, line.by ?? line.from ?? line.status ?? null, line.name ?? line.text]);

test('a player\'s wish in Brain mode reads from top to bottom: what was said, decided, called, and how it came out', async t => {
    const { agent, lines, sent } = logged(t, { replies: {
        brain: [['Wood first.', [call('directTask', { objective: 'Get wood' })]], ['', [call('say', { message: 'Got it.' })]]],
        task: [['Looking about.', [call('modes')]], ['', [call('taskDone', { summary: 'wood in hand' })]]],
    } });
    agent.bot.modes.getDocs = () => 'all on';
    await agent.handleMessage('Steve', 'get wood');
    await until(() => lines().some(line => line.type === 'said'));
    assert.deepEqual(shown(lines()), [
        ['start', null, 'The bot started.'],
        ['heard', 'Steve', 'get wood'],
        ['thought', 'brain', 'Wood first.'],
        ['tool', 'brain', 'directTask'],
        ['thought', 'task', 'Looking about.'],
        ['tool', 'task', 'modes'],
        ['tool', 'task', 'taskDone'],
        ['job', 'done', 'Get wood\nwood in hand'],
        ['wake', null, lines()[8].text],
        ['tool', 'brain', 'say'],
        ['said', null, 'Got it.'],
    ]);
    assert.match(lines()[8].text, /^Task done: /);
    const modes = sent.filter(line => line.name === 'modes');
    assert.deepEqual(modes.map(line => line.status), ['running', 'ok'], 'the line is there before the result is');
    assert.equal(modes[0].id, modes[1].id);
});

test('an answer is one line, as it is said, and not a thought before it as well', async t => {
    const { agent, lines } = logged(t, { mode: 'native', replies: { conversation: [['Hello Steve!', []]] } });
    await agent.handleMessage('Steve', 'hi');
    await until(() => lines().some(line => line.type === 'said'));
    assert.deepEqual(shown(lines()).slice(1), [['heard', 'Steve', 'hi'], ['said', null, 'Hello Steve!']]);
});

test('a call that failed, one that was refused before it began, and a failed request each say so', async t => {
    const { agent, lines } = logged(t, { mode: 'native', settings: { max_tool_calls_per_response: 1 }, replies: { conversation: [
        ['', [call('goToPlayer', { player_name: 5 }, 'a'), call('modes', {}, 'b')]], new Error('no such model')] } });
    t.mock.method(console, 'warn', () => {});
    await agent.handleMessage('Steve', 'come');
    const tools = lines().filter(line => line.type === 'tool');
    assert.deepEqual(tools.map(line => [line.name, line.status]), [['goToPlayer', 'failed'], ['modes', 'blocked']]);
    assert.match(tools[1].text, /budget/);
    assert.match(lines().find(line => line.type === 'error').text, /failed: no such model/);
});

test('keys, passwords in addresses and endless texts never reach the log', async t => {
    const key = 'sk-very-secret-0123456789';
    const { agent, sent } = logged(t, { mode: 'native', replies: { conversation: [[`the key is ${key}`, [call('searchWiki', { query: `http://me:hunter2@host/${key}` })]]] } },
        { decisions: { api_key: key } });
    const { getCommand } = await import('../../src/agent/commands/index.js');
    t.mock.method(getCommand('!searchWiki'), 'perform', () => Promise.resolve(`${key} `.repeat(1000)));
    await agent.handleMessage('Steve', key);
    const all = JSON.stringify(sent);
    assert.ok(sent.some(line => line.type === 'tool' && line.status === 'ok'));
    assert.doesNotMatch(all, /sk-very|hunter2/);
    assert.ok(sent.every(line => (line.text ?? '').length <= 1501));
});

test('a mode that acts without a word is told of by its name', async t => {
    const { agent, lines } = logged(t, { mode: 'native' });
    const act = label => run(agent, ACTION, async () => ({ success: true }), label, async () => {});
    agent.shut_up = true;
    await inTurnOf('self_defense', () => act('mode:self_defense'));
    await inTurnOf('eating', () => { say(agent, 'Eating bread.'); return act('mode:eating'); });
    await act('action:dig');
    await inTurnOf('unstuck', () => say(agent, 'I\'m stuck!')); // and does nothing about it
    await inTurnOf('hunting', () => act('mode:hunting'));
    assert.deepEqual(shown(lines()).slice(1), [['mode', null, 'self defense'], ['mode', null, 'Eating bread.'], ['mode', null, 'I\'m stuck!'], ['mode', null, 'hunting']]);
});

test('what a mode says, a goal, a stop and a death are lines too', async t => {
    const { agent, lines } = logged(t, { replies: { task: [['', [call('modes')]]] } });
    modeSayingsOf(agent.bot.modes).tell('said', { message: 'Picking up item!' });
    agent.agentSystem.brain.goals.addGoal('Iron');
    agent.bot.emit('death');
    agent.agentSystem.currentDirective = { id: '1', objective: 'Dig' };
    agent.agentSystem.cancelTask();
    await agent.agentSystem.apply(call('say', { message: 'hi' }), 'Steve');
    assert.deepEqual(shown(lines()).slice(1), [['mode', null, 'Picking up item!'], ['goal', null, 'New goal: Iron'], ['death', null, 'The bot died.'],
        ['stop', null, 'Dig'], ['job', 'stopped', 'Dig'], ['said', null, 'hi']]);
});

test('what woke the Brain is read from its turn, and a player\'s message is no waking', () => {
    const turn = content => [{ role: 'user', content }];
    assert.equal(wakeIn(turn('system: [Supervision event] You died.\nGo on.\nGoals:\nnone\nCurrent task: none')), 'You died.\nGo on.');
    assert.equal(wakeIn(turn('Steve: hello\nGoals:\nnone')), null);
    assert.equal(wakeIn([]), null);
});

test('it runs only when its setting is on', () => {
    assert.equal(liveLog.enabled({ live_log: true }), true);
    assert.equal(liveLog.enabled({}), false);
});

test('a call of the Brain\'s that was not carried out, or went wrong, says so', async t => {
    const { agent, lines } = logged(t, { replies: { brain: [
        ['', [call('directTask', {}, 'a'), call('say', { message: 'On my way.' }, 'b')]], ['', [call('say', { message: 'What was it?' }, 'c')]]] } });
    t.mock.method(console, 'warn', () => {});
    await agent.handleMessage('Steve', 'get wood');
    const tools = lines().filter(line => line.type === 'tool');
    assert.deepEqual(tools.map(line => [line.name, line.status]), [['directTask', 'failed'], ['say', 'blocked'], ['say', 'ok']]);
});

test('a call of the Brain\'s made after a stop is cancelled, and one whose words begin like a failure is not one', async t => {
    const { agent, lines } = logged(t);
    let stopped = false;
    agent.agentSystem.apply = () => { stopped = true; return Promise.resolve('Failed goals: none.'); };
    agent.agentSystem.brain.processRequest = () => Promise.resolve({ operations: [call('viewGoals', {}, 'a'), call('wait', {}, 'b')] });
    const statuses = () => lines().filter(line => line.type === 'tool').map(line => line.status);
    await agent.agentSystem.assess('Steve', 'hi', () => stopped); // stopped once the first has begun
    assert.deepEqual(statuses(), ['ok', 'cancelled']);
    await agent.agentSystem.assess('Steve', 'hi', () => stopped); // and while the Brain was still answering
    assert.deepEqual(statuses(), ['ok', 'cancelled', 'cancelled', 'cancelled']);
});
