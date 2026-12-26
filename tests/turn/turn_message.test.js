// A message the agent is handed: who it is from, and the modules that stand in its handling
// (src/agent/turn/points.js, src/agent/turn/origin.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Agent } from '../../src/agent/agent.js';
import convoManager from '../../src/agent/conversation.js';
import { MESSAGE } from '../../src/agent/turn/points.js';
import { originOf } from '../../src/agent/turn/origin.js';
import { kernelOf } from '../../src/agent/framework/index.js';
import { attach } from '../helpers/attach.js';

/** An agent whose own handling records what reached it, and answers "model". */
function chatAgent() {
    const reached = [];
    const agent = Object.assign(new Agent(), { name: 'Bot', bot: new EventEmitter() });
    agent._handleMessage = async (source, message) => { reached.push([source, message]); return 'model'; };
    return { agent, reached };
}

test('who a message is from: a player, another bot, the bot itself, the system, the page, or nobody that can be told', () => {
    const agent = { name: 'Bot' };
    convoManager.updateAgents([{ name: 'Bot', in_game: true }, { name: 'OtherBot', in_game: true }]);
    try {
        assert.equal(originOf(agent, 'Steve'), 'player');
        assert.equal(originOf(agent, 'OtherBot'), 'bot');
        assert.equal(originOf(agent, 'Bot'), 'self');
        assert.equal(originOf(agent, 'system'), 'system');
        assert.equal(originOf(agent, 'ADMIN'), 'admin', 'the MindServer page\'s default name');
        assert.equal(originOf({ ...agent, bot: { players: { ADMIN: {} } } }, 'ADMIN'), 'player', 'unless a player of that name is in the game');
        for (const source of ['', null, undefined, 7, {}]) assert.equal(originOf(agent, source), 'unknown');
    } finally { convoManager.updateAgents([]); }
});

test('an agent no module stands in the messages of answers each one itself', async () => {
    const { agent, reached } = chatAgent();
    attach(agent, () => {});
    assert.equal(await agent.handleMessage('Steve', 'hello'), 'model');
    assert.deepEqual(reached, [['Steve', 'hello']]);
});

test('a module that answers a message itself keeps it from the model, and the others still get theirs', async () => {
    const { agent, reached } = chatAgent();
    const taken = [];
    attach(agent, ctx => ctx.intercept(MESSAGE, 'answer', (next, source, message, ...rest) => {
        if (message !== '!ping') return next(source, message, ...rest);
        taken.push(source);
        return true;
    }));
    assert.equal(await agent.handleMessage('Steve', '!ping'), true);
    assert.equal(await agent.handleMessage('Steve', 'hello'), 'model');
    assert.deepEqual(taken, ['Steve']);
    assert.deepEqual(reached, [['Steve', 'hello']]);
    // The agent's modules taken down, every message is its own again.
    kernelOf(agent).dispose();
    assert.equal(await agent.handleMessage('Steve', '!ping'), 'model');
});
