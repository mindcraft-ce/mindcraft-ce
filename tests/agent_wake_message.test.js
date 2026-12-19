// A start-up message (a session's "wake" prompt, a restart's first message) is not lost when the bot last
// talked to another bot that is not in the game yet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import { Agent } from '../src/agent/agent.js';
import convoManager from '../src/agent/conversation.js';

function startingAgent(t) {
    t.mock.method(console, 'log', () => {});
    t.after(() => setSettings({}));
    setSettings({ ...rootSettings, language: 'en', only_chat_with: [] });
    const agent = new Agent();
    agent.name = 'Andy';
    agent.history = { add() {}, save: () => Promise.resolve(), getHistory: () => [] };
    agent.self_prompter = { handleLoad: () => Promise.resolve(), isActive: () => false };
    agent.bot = Object.assign(new EventEmitter(), {
        modes: { behavior_log: '' },
        autoEat: { setOpts() {}, enableAuto() {}, eat: () => Promise.resolve(true) },
        food: 20,
        entity: { position: new Vec3(0, 64, 0) },
        entities: {},
    });
    const handled = [], opened = [];
    agent.handleMessage = (source, message) => { handled.push([source, message]); return Promise.resolve(false); };
    agent.openChat = message => { opened.push(message); };
    return { agent, handled, opened };
}

test('the start-up message is used when the last sender is not in the game', async t => {
    const { agent, handled } = startingAgent(t);
    t.mock.method(convoManager, 'otherAgentInGame', () => false);
    const sent = t.mock.method(convoManager, 'receiveFromBot', () => {});
    await agent._setupEventHandlers({ last_sender: 'Bob' }, 'Your session was loaded. Carry on.');
    assert.equal(agent.last_sender, 'Bob');
    assert.equal(sent.mock.callCount(), 0);
    assert.deepEqual(handled, [['system', 'Your session was loaded. Carry on.']]);
});

test('a last sender in the game gets the conversation back instead', async t => {
    const { agent, handled } = startingAgent(t);
    t.mock.method(convoManager, 'otherAgentInGame', () => true);
    const sent = t.mock.method(convoManager, 'receiveFromBot', () => {});
    await agent._setupEventHandlers({ last_sender: 'Bob' }, 'Your session was loaded. Carry on.');
    assert.equal(sent.mock.callCount(), 1);
    assert.equal(sent.mock.calls[0].arguments[0], 'Bob');
    assert.deepEqual(handled, []);
});

test('with no start-up message and the last sender away, the bot says hello', async t => {
    const { agent, handled, opened } = startingAgent(t);
    t.mock.method(convoManager, 'otherAgentInGame', () => false);
    await agent._setupEventHandlers({ last_sender: 'Bob' }, null);
    assert.deepEqual(handled, []);
    assert.deepEqual(opened, ['Hello world! I am Andy']);
});
