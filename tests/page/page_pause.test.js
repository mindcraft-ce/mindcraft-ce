// The pause before a tool call (src/agent/page/pause.js): each call waits for the person at the page, and nothing keeps
// one waiting after its work was stopped or the person left.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runAlone } from '../../src/agent/framework/index.js';
import pageControls from '../../src/agent/page/index.js';
import { answerPage, pageStateOf } from '../../src/agent/page/points.js';
import { agentAtWork, call, until } from '../helpers/brain_at_work.js';
import { panels } from '../helpers/panels.js';

function paused(t, options, config = { pause_before_tools: true }) {
    const work = agentAtWork(t, options);
    const clock = { now: 0 };
    const awake = setInterval(() => {}, 1000); // the pause's own clock keeps no process running
    t.after(() => clearInterval(awake));
    work.agent.bot.modes.getDocs = () => 'all on';
    runAlone(pageControls, work.agent, { config, now: () => clock.now });
    const state = () => pageStateOf(work.agent).tool_pause;
    return { ...work, clock, state, answer: args => answerPage(work.agent, 'tool_pause', args), waiting: async () => { await until(() => state().waiting.length); return state().waiting[0]; },
        results: () => work.asked.at(-1).messages.filter(turn => turn.role === 'tool').map(turn => turn.content) };
}
const native = (...calls) => ({ mode: 'native', replies: { conversation: calls.map(each => ['', [each]]) } });

test('off, as it is unless switched on, no call waits', async t => {
    const { agent, state, results } = paused(t, native(call('modes')), {});
    assert.deepEqual(state(), { on: false, waiting: [] });
    await agent.handleMessage('Steve', 'look');
    assert.deepEqual(results(), ['all on']);
});

test('a call waits until it is run, skipped, changed or answered with words, and the model reads which', async t => {
    const { agent, state, answer, waiting, results } = paused(t, native(call('modes', {}, 'a'), call('modes', {}, 'b'), call('searchWiki', { query: 'iron' }, 'c'), call('modes', {}, 'd')));
    const { getCommand } = await import('../../src/agent/commands/index.js');
    t.mock.method(getCommand('!searchWiki'), 'perform', (_agent, query) => Promise.resolve(`About ${query}.`));
    state();
    const turn = agent.handleMessage('Steve', 'look');
    const first = await waiting();
    assert.deepEqual([first.name, first.by, first.arguments], ['modes', 'conversation', {}]);
    await answer({ id: first.id, do: 'run' });
    await answer({ id: (await waiting()).id, do: 'skip' });
    const third = await waiting();
    assert.match((await answer({ id: third.id, do: 'run', arguments: 'gold' })).error, /an object/);
    await answer({ id: third.id, do: 'run', arguments: { query: 'gold' } });
    const fourth = await waiting();
    assert.match((await answer({ id: fourth.id, do: 'tell' })).error, /Say something/);
    await answer({ id: fourth.id, do: 'tell', words: 'It is late, go to bed.' });
    await turn;
    const [ran, skipped, changed, told] = results();
    assert.equal(ran, 'all on');
    assert.match(skipped, /^\[blocked: skipped\] This call was NOT carried out/);
    assert.match(changed, /changed what this call was given to {"query":"gold"}\.\)\nAbout gold\.$/);
    assert.match(told, /says instead: It is late, go to bed\.$/);
    assert.match((await answer({ id: '1', do: 'run' })).error, /no longer waiting/);
});

test('a stop lets go of a waiting call, and it is never carried out', async t => {
    const { agent, state, waiting } = paused(t, native(call('modes')));
    let ran = false;
    agent.bot.modes.getDocs = () => { ran = true; return ''; };
    state();
    const turn = agent.handleMessage('Steve', 'look');
    await waiting();
    await agent.handleMessage('Steve', 'stop');
    await turn;
    assert.equal(ran, false);
    assert.deepEqual(state().waiting, []);
});

test('in Brain mode a new job in the place of one that waits is not held up by it', async t => {
    const { agent, state, answer, waiting } = paused(t, { replies: {
        brain: [['', [call('directTask', { objective: 'Look about' }, 'a')]], ['', [call('directTask', { objective: 'Go home', replace: true }, 'b')]]],
        task: [['', [call('modes', {}, 'c')]]] } });
    state();
    void agent.handleMessage('Steve', 'look about');
    await answer({ id: (await waiting()).id, do: 'run' });
    assert.equal((await waiting()).name, 'modes');
    void agent.handleMessage('Steve', 'go home');
    await until(() => state().waiting.some(held => held.name === 'directTask'));
    await answer({ id: state().waiting.find(held => held.name === 'directTask').id, do: 'run' });
    await until(() => !state().waiting.length);
    assert.deepEqual(state().waiting, []);
});

test('switched off, or with nobody at the page any more, a waiting call is run and later ones don\'t wait', async t => {
    for (const leave of ['switch', 'page']) {
        const { agent, clock, state, answer, waiting, results } = paused(t, native(call('modes', {}, 'a'), call('modes', {}, 'b')));
        state();
        const turn = agent.handleMessage('Steve', 'look');
        await waiting();
        if (leave === 'switch') assert.equal((await answer({ on: false })).result.on, false);
        else clock.now += 60000;
        await turn;
        assert.deepEqual(results(), ['all on', 'all on'], leave);
    }
});

test('what the bot is told to stop with, and the Brain having nothing to do, never wait', async t => {
    const { agent, state } = paused(t, native(call('stop')));
    state();
    agent.actions.stop = async () => {};
    await agent.handleMessage('Steve', 'look');
    assert.deepEqual(state().waiting, []);
});

test('the Brain reads what it was told in place of a job, or that one was skipped, and goes on from there', async t => {
    for (const [answered, read] of [[{ do: 'tell', words: 'Not that hill, the one behind the house.' }, /Not that hill/], [{ do: 'skip' }, /skipped it/]]) {
        const { agent, asked, answer, waiting, state } = paused(t, { replies: { brain: [['', [call('directTask', { objective: 'Dig into the hill' })]]] } });
        state();
        const turn = agent.handleMessage('Steve', 'get me some stone');
        await answer({ id: (await waiting()).id, ...answered });
        await turn;
        const brain = asked.filter(({ role }) => role === 'brain');
        assert.equal(brain.length, 2, 'it is asked again');
        assert.ok(brain[1].messages.some(({ content }) => read.test(content)));
        t.mock.restoreAll();
    }
});

test('a Brain that says something and has its job turned down still reads why', async t => {
    const { agent, asked, answer, waiting, state } = paused(t, { replies: { brain: [['', [call('say', { message: 'On my way.' }, 'a'), call('directTask', { objective: 'Dig' }, 'b')]]] } });
    state();
    const turn = agent.handleMessage('Steve', 'get me some stone');
    await answer({ id: (await waiting()).id, do: 'run' });
    await until(() => state().waiting[0]?.name === 'directTask');
    await answer({ id: state().waiting[0].id, do: 'tell', words: 'Wait for me.' });
    await turn;
    assert.equal(asked.filter(({ role }) => role === 'brain').length, 2);
});

test('a call that waited is off the card once its bot is out of the game', () => {
    const drawn = [];
    const scope = { drawGoals() {}, drawUsage() {}, drawPause: (n, pause) => drawn.push([n, pause]) };
    const { onPanelAgents } = panels(['onPanelAgents', 'onPanelState'], { ...scope, window: { lastStates: { Andy: { answers: { tool_pause: 'waits' } }, Bea: { answers: { tool_pause: 'on' } } } }, isPanelOpen: () => false });
    onPanelAgents([{ name: 'Andy', in_game: false }, { name: 'Bea', in_game: true }]);
    assert.deepEqual(drawn.filter(([n]) => n === 'Andy').at(-1), ['Andy', null]);
    assert.deepEqual(drawn.filter(([n]) => n === 'Bea').at(-1), ['Bea', 'on']);
});

test('a call that is changed keeps the secrets the page was not shown, and none is sent as the word it was shown as', async t => {
    const key = 'sk-hidden-0123456789';
    const { agent, state, answer, waiting } = paused(t, native(call('searchWiki', { query: `about ${key}`, more: { list: [key, 'plain'], pin: 1 } }, 'a'), call('searchWiki', { query: key }, 'b')),
        { pause_before_tools: true, decisions: { api_key: key } });
    const { getCommand } = await import('../../src/agent/commands/index.js');
    const given = [];
    t.mock.method(getCommand('!searchWiki'), 'perform', (_agent, ...args) => { given.push(args); return Promise.resolve('Found.'); });
    const { TOOL_CALL } = await import('../../src/agent/commands/points.js');
    const { attach } = await import('../helpers/attach.js');
    const carried = [];
    attach(agent, ctx => ctx.intercept(TOOL_CALL, 'record', (_next, held) => { carried.push(held.arguments); return 'Done.'; }));
    state();
    const turn = agent.handleMessage('Steve', 'look');
    const first = await waiting();
    assert.deepEqual(first.arguments, { query: 'about [secret]', more: { list: ['[secret]', 'plain'], pin: 1 } });
    assert.match((await answer({ id: first.id, do: 'run', arguments: { ...first.arguments, query: 'all about [secret]' } })).error, /not shown/);
    assert.equal(state().waiting[0].id, first.id, 'it still waits');
    await answer({ id: first.id, do: 'run', arguments: { ...first.arguments, more: { list: ['[secret]', 'plain'], pin: 2 } } });
    await answer({ id: (await waiting()).id, do: 'run', arguments: { query: '[secret]' } });
    await turn;
    assert.deepEqual(carried, [{ query: `about ${key}`, more: { list: [key, 'plain'], pin: 2 } }, { query: key }]);
});

test('a login in an address is hidden from the page too', async t => {
    const { agent, state, answer, waiting } = paused(t, native(call('searchWiki', { query: 'http://me:hunter2@host/x' })));
    state();
    const turn = agent.handleMessage('Steve', 'look');
    const held = await waiting();
    assert.equal(held.arguments.query, 'http://[secret]@host/x');
    await answer({ id: held.id, do: 'skip' });
    await turn;
});
