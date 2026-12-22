// In-game chat fixes: admin command feedback is ignored, listen_cooldown batches messages, rejections are logged,
// and long in-game chat is truncated while the full reply goes to the server UI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import { Agent } from '../src/agent/agent.js';
import { serverProxy } from '../src/agent/mindserver_proxy.js';

async function agentWithHandlers(t, overrides = {}) {
    t.mock.method(console, 'log', () => {});
    setSettings({ ...rootSettings, language: 'en', max_commands: 3, only_chat_with: [],
        listen_cooldown: 0, max_ingame_chat_chars: 1000, ...overrides });
    const agent = new Agent();
    agent.name = 'TestBot';
    agent.shut_up = false;
    agent.actions = { currentActionLabel: '', executing: false };
    agent.self_prompter = { isActive: () => false, isPaused: () => false, state: 'stopped', isStopped: () => true };
    agent.history = { add: async () => {}, save: async () => {}, getHistory: () => [] };
    const bot = Object.assign(new EventEmitter(), {
        modes: { behavior_log: '', flushBehaviorLog: () => '' },
        autoEat: { setOpts() {}, enableAuto() {}, async eat() { return true; } },
        food: 20,
        entity: { position: new Vec3(0, 64, 0) },
        entities: {},
    });
    bot.entities[0] = bot.entity;
    agent.bot = bot;
    await agent._setupEventHandlers(null, null, 'note');
    return { agent, bot };
}

test('chat.type.admin command feedback is ignored while normal open chat is handled', async t => {
    const { agent, bot } = await agentWithHandlers(t);
    const calls = [];
    agent.answerMessage = (source, message) => { calls.push([source, message]); return Promise.resolve(); };
    bot.emit('chat', 'Steve', '[Steve: Set the time to 1000]', 'chat.type.admin');
    bot.emit('chat', 'Steve', 'hello there');
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(calls, [['Steve', 'hello there']]);
});

test('listen_cooldown gathers messages in a row into one prompt and puts each in history as it comes', async t => {
    const { agent, bot } = await agentWithHandlers(t, { listen_cooldown: 40 });
    const history = [], calls = [], commands = [];
    agent.history.add = (source, message) => { history.push([source, message]); };
    agent.answerMessage = (source, message) => { calls.push([source, message]); return Promise.resolve(); };
    agent.handleMessage = (source, message) => { commands.push([source, message]); return Promise.resolve(); };
    bot.emit('whisper', 'Steve', 'first');
    bot.emit('whisper', 'Steve', 'second');
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(calls, [], 'the answer waits for the cooldown');
    assert.deepEqual(history, [['Steve', 'first'], ['Steve', 'second']]);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.deepEqual(calls, [['Steve', 'first\nsecond']]);

    // A typed !command bypasses the cooldown.
    bot.emit('whisper', 'Steve', '!stop');
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(commands, [['Steve', '!stop']]);
});

test('a typed command cancels older messages still waiting in listen_cooldown', async t => {
    const { agent, bot } = await agentWithHandlers(t, { listen_cooldown: 50 });
    const history = [], calls = [];
    agent.history.add = (source, message) => { history.push([source, message]); };
    agent.answerMessage = (source, message) => { calls.push(['answer', source, message]); return Promise.resolve(); };
    agent.handleMessage = (source, message) => { calls.push(['command', source, message]); return Promise.resolve(); };
    bot.emit('whisper', 'Steve', 'do something');
    await new Promise(resolve => setTimeout(resolve, 10));
    bot.emit('whisper', 'Steve', '!stop');
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.deepEqual(calls, [['command', 'Steve', '!stop']], 'the older message never starts a request after !stop');
    assert.deepEqual(history, [['Steve', 'do something']], 'what was said is kept in history');
});

test('a slow history write does not hold the answer back, and a later stop cancels only newer chat', async t => {
    const { agent, bot } = await agentWithHandlers(t, { listen_cooldown: 20 });
    const gate = Promise.withResolvers();
    const history = [], calls = [];
    agent.history.add = (source, message) => {
        history.push([source, message]);
        if (message === 'first') return gate.promise;
    };
    agent.answerMessage = (source, message) => { calls.push(['answer', source, message]); return Promise.resolve(); };
    agent.handleMessage = (source, message) => { calls.push(['command', source, message]); return Promise.resolve(); };
    bot.emit('whisper', 'Steve', 'first');
    bot.emit('whisper', 'Steve', 'second');
    await new Promise(resolve => setTimeout(resolve, 40));
    bot.emit('whisper', 'Steve', 'third');
    bot.emit('whisper', 'Steve', '!stop');
    gate.resolve();
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.deepEqual(calls, [['answer', 'Steve', 'first\nsecond'], ['command', 'Steve', '!stop']],
        'the batch is answered on time; the chat after it waits and is cancelled by the stop');
    assert.ok(history.some(([source, message]) => source === 'Steve' && message === 'third'));
});

test('listen_cooldown of 0 answers at once and only_chat_with still filters speakers', async t => {
    const { agent, bot } = await agentWithHandlers(t, { listen_cooldown: 0, only_chat_with: ['Alice'] });
    const calls = [];
    agent.answerMessage = (source, message) => { calls.push([source, message]); return Promise.resolve(); };
    bot.emit('whisper', 'Bob', 'ignored');
    bot.emit('whisper', 'Alice', 'answered');
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(calls, [['Alice', 'answered']]);
});

test('a rejected handleMessage is caught and logged by the chat handler', async t => {
    const { agent, bot } = await agentWithHandlers(t, { listen_cooldown: 0 });
    const errors = t.mock.method(console, 'error', () => {});
    agent.answerMessage = async () => { throw new Error('model exploded'); };
    bot.emit('whisper', 'Steve', 'hello');
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(errors.mock.calls.some(call => String(call.arguments[0]).includes('Error handling message')));
});

test('long in-game chat is truncated with an ellipsis while the server sees the full message', async t => {
    setSettings({ only_chat_with: [], chat_ingame: true, speak: false, language: 'en', max_ingame_chat_chars: 12 });
    const outputs = [];
    t.mock.method(serverProxy, 'getSocket', () => ({ emit: (...args) => outputs.push(args) }));
    const agent = new Agent();
    agent.name = 'Andy';
    const sent = [];
    agent.bot = { supportFeature: () => false, chat: message => sent.push(message) };
    const full = '12345678901234567890';
    await agent.openChat(full);
    assert.equal(sent[0], '123456789...');
    const botOutput = outputs.find(args => args[0] === 'bot-output');
    assert.equal(botOutput[2], full);
    t.after(() => setSettings({}));
});
