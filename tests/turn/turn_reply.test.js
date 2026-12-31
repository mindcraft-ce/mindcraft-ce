// What the bot says goes out through REPLY (src/agent/turn/points.js): an answer routed to whoever it is for, and
// words said in open chat. It answers where the words went, which a module that watches is told.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setSettings } from '../../src/agent/settings.js';
import { Agent } from '../../src/agent/agent.js';
import convoManager from '../../src/agent/conversation.js';
import { serverProxy } from '../../src/agent/mindserver_proxy.js';
import { Refusal } from '../../src/agent/framework/index.js';
import { REPLY } from '../../src/agent/turn/points.js';
import { attach } from '../helpers/attach.js';

function talkingAgent(t) {
    t.after(() => setSettings({}));
    setSettings({ only_chat_with: [], chat_ingame: true, speak: false, language: 'en', max_ingame_chat_chars: 1000 });
    t.mock.method(serverProxy, 'getSocket', () => ({ emit() {} }));
    const inGame = [];
    const agent = new Agent();
    agent.name = 'Andy';
    agent.shut_up = false;
    agent.bot = Object.assign(new EventEmitter(), { supportFeature: () => false, chat: message => inGame.push(message) });
    const told = [];
    attach(agent, ctx => ctx.observe(REPLY, ({ args, result }) => told.push([...args, result])));
    return { agent, inGame, told };
}

test('an answer to a player is said in open chat, and the modules are told to whom and where', async t => {
    const { agent, inGame, told } = talkingAgent(t);
    assert.equal(await agent.routeResponse('Steve', 'On my way.'), 'chat');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(inGame, ['On my way.']);
    assert.deepEqual(told, [['Steve', 'On my way.', 'chat']]);
});

test('words said in open chat by themselves go out through REPLY too, to no one named', async t => {
    const { agent, inGame, told } = talkingAgent(t);
    assert.equal(await agent.openChat('I am on fire!'), 'chat');
    assert.deepEqual(inGame, ['I am on fire!']);
    assert.deepEqual(told, [[null, 'I am on fire!', 'chat']]);
});

test('an answer to another bot in conversation goes to that conversation, never to the game\'s chat', async t => {
    const { agent, inGame, told } = talkingAgent(t);
    t.mock.method(convoManager, 'isOtherAgent', name => name === 'Bob');
    t.mock.method(convoManager, 'inConversation', name => name === 'Bob');
    const sent = t.mock.method(convoManager, 'sendToBot', () => {});
    assert.equal(await agent.routeResponse('Bob', 'Hello bot.'), 'bot');
    assert.deepEqual(sent.mock.calls.map(call => call.arguments), [['Bob', 'Hello bot.']]);
    assert.deepEqual(inGame, []);
    assert.deepEqual(told, [['Bob', 'Hello bot.', 'bot']]);
});

test('a quiet bot says nothing, and a refusal keeps the words back', async t => {
    const { agent, inGame, told } = talkingAgent(t);
    agent.shut_up = true;
    assert.equal(await agent.routeResponse('Steve', 'not said'), null);
    agent.shut_up = false;
    attach(agent, ctx => ctx.intercept(REPLY, 'words', async (next, to, message) => {
        if (message.includes('secret')) throw new Refusal('not for the chat');
        return await next(to, message);
    }));
    assert.equal(await agent.routeResponse('Steve', 'the secret base'), null);
    assert.equal(await agent.openChat('a secret'), null);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(inGame, []);
    assert.deepEqual(told, [['Steve', 'not said', null], ['Steve', 'the secret base', null], [null, 'a secret', null]]);
});
