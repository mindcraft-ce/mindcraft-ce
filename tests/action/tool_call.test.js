// TOOL_CALL (src/agent/commands/points.js): every call a model makes of a tool passes it, whoever the model is, and a
// module there decides whether it is carried out and with what.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Refusal } from '../../src/agent/framework/index.js';
import { TOOL_CALL } from '../../src/agent/commands/points.js';
import { toolResult } from '../../src/agent/tool_result.js';
import { attach } from '../helpers/attach.js';
import { agentAtWork, call, until } from '../helpers/brain_at_work.js';

test('the Brain\'s calls and the Task\'s both pass, each saying who made it; what ends a job does not', async t => {
    const { agent } = agentAtWork(t, { replies: { brain: [['', [call('directTask', { objective: 'Look about' })]]], task: [['', [call('modes')]]] } });
    const passed = [];
    attach(agent, ctx => ctx.intercept(TOOL_CALL, 'record', (next, each, how) => { passed.push([how.by, each.name, how.stopped()]); return next(each, how); }));
    agent.bot.modes.getDocs = () => 'modes';
    await agent.handleMessage('Steve', 'look about');
    await until(() => passed.length >= 3);
    assert.deepEqual(passed, [['brain', 'directTask', false], ['task', 'modes', false], ['brain', 'wait', false]]);
});

test('a module gives a call other arguments, or a result in its place, and the model reads what came of it', async t => {
    const { agent, asked } = agentAtWork(t, { mode: 'native', replies: { conversation: [
        ['', [call('searchWiki', { query: 'iron' }, 'a')]], ['', [call('savedPlaces', {}, 'b'), call('modes', {}, 'c')]]] } });
    const wiki = [];
    attach(agent, ctx => ctx.intercept(TOOL_CALL, 'review', (next, each, how) => {
        if (each.name === 'searchWiki') return next({ ...each, arguments: { query: 'gold' } }, { ...how, perform: async given => { wiki.push(given.arguments); return 'Gold is yellow.'; } });
        if (each.name === 'savedPlaces') return toolResult('blocked', 'Not now.', 'skipped');
        throw new Refusal('House rule.');
    }));
    await agent.handleMessage('Steve', 'read up on iron');
    assert.deepEqual(wiki, [{ query: 'gold' }]);
    const results = asked.at(-1).messages.filter(turn => turn.role === 'tool').map(turn => turn.content);
    assert.deepEqual(results, ['Gold is yellow.', '[blocked: skipped] Not now.', '[blocked: refused] House rule.']);
});

test('a text model\'s command passes with its arguments by name, and is written out again when they change', async t => {
    const { agent, turns } = agentAtWork(t, { mode: 'text', replies: { conversation: ['Noted. !rememberHere("base")', '!savedPlaces'] } });
    const passed = [], places = [];
    agent.memory_bank = { rememberPlace: name => places.push(name) };
    attach(agent, ctx => ctx.intercept(TOOL_CALL, 'review', (next, each, how) => {
        passed.push(each);
        return each.name === 'rememberHere' ? next({ ...each, arguments: { name: 'the "old" base' } }, how) : toolResult('blocked', 'Leave the places.', 'skipped');
    }));
    await agent.handleMessage('Steve', 'go');
    assert.deepEqual(passed.map(each => [each.name, each.arguments]), [['rememberHere', { name: 'base' }], ['savedPlaces', {}]]);
    assert.deepEqual(places, ["the 'old' base"]);
    assert.ok(turns.some(turn => turn.name === 'system' && turn.content.includes('Leave the places.')), 'the result in its place is in the conversation');
});

test('a stop while a call waits is seen by whoever keeps it waiting', async t => {
    const { agent } = agentAtWork(t, { mode: 'native', replies: { conversation: [['', [call('modes')]]] } });
    let stopped = null, done = false;
    attach(agent, ctx => ctx.intercept(TOOL_CALL, 'review', async (_next, _call, how) => {
        stopped = how.stopped;
        await until(() => how.stopped());
        done = true;
        return toolResult('cancelled', 'Stopped.');
    }));
    const turn = agent.handleMessage('Steve', 'go');
    await until(() => stopped);
    assert.equal(stopped(), false);
    await agent.handleMessage('Steve', 'stop');
    await turn;
    assert.ok(done);
});
