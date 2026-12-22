// Every message a player sends passes one intake, once and in order. Chat goes into history as it comes; the
// listen_cooldown batch only decides when the model answers, and a command from a player or the page cancels that answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import { Agent } from '../src/agent/agent.js';
import { AgentSystem } from '../src/agent/agents/system.js';
import { executeCommand } from '../src/agent/commands/index.js';
import { executeTool } from '../src/agent/commands/tool_registry.js';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// An agent whose model answers every prompt with a plain reply, recording the history it was given.
async function chattyAgent(t, overrides = {}) {
    t.mock.method(console, 'log', () => {});
    t.after(() => setSettings({}));
    setSettings({ ...rootSettings, language: 'en', max_commands: 3, only_chat_with: [],
        listen_cooldown: 40, ...overrides });
    const agent = new Agent();
    agent.name = 'TestBot';
    agent.shut_up = false;
    agent.actions = { currentActionLabel: '', executing: false, stop: async () => {}, cancelResume() {} };
    agent.self_prompter = {
        isActive: () => false, isPaused: () => false, state: 'stopped', isStopped: () => true,
        shouldInterrupt: () => false, handleUserPromptedCmd() {},
    };
    const history = [];
    agent.history = {
        add: (source, message) => { history.push([source, message]); },
        save: async () => {},
        getHistory: () => history.map(([source, message]) => ({ role: 'user', content: `${source}: ${message}` })),
    };
    const prompts = [];
    agent.prompter = {
        promptConvo: messages => { prompts.push(messages.map(m => m.content)); return Promise.resolve('okay'); },
    };
    const said = [];
    agent.routeResponse = (to, message) => { said.push([to, message]); };
    const bot = Object.assign(new EventEmitter(), {
        modes: { behavior_log: '', flushBehaviorLog: () => '' },
        autoEat: { setOpts() {}, enableAuto() {}, eat: () => Promise.resolve(true) },
        food: 20,
        entity: { position: new Vec3(0, 64, 0) },
        entities: {},
        interrupt_code: false,
        output: '',
    });
    agent.bot = bot;
    await agent._setupEventHandlers(null, null, 'note');
    return { agent, bot, history, prompts, said };
}

test('a stop from the MindServer page cancels chat still waiting on the cooldown', async t => {
    const { agent, bot, history, prompts } = await chattyAgent(t);
    bot.emit('whisper', 'Steve', 'go dig a tunnel');
    await wait(10);
    await agent.runUserCommand('ADMIN', '!stop', () => Promise.resolve('Agent stopped.'));
    await wait(80);
    assert.deepEqual(prompts, [], 'the older message is not answered after the stop');
    assert.ok(history.some(([, message]) => message === 'go dig a tunnel'), 'what was said is kept in history');
});

test('a !stop a player types cancels chat still waiting on the cooldown', async t => {
    const { bot, prompts, said } = await chattyAgent(t);
    bot.emit('whisper', 'Steve', 'go dig a tunnel');
    await wait(10);
    bot.emit('whisper', 'Steve', '!stop');
    await wait(80);
    assert.deepEqual(prompts, []);
    assert.deepEqual(said.at(-1), ['Steve', 'Agent stopped.']);
});

test('a stop the model runs leaves chat still waiting on the cooldown to be answered', async t => {
    for (const stop of [agent => executeCommand(agent, '!stop'), agent => executeTool(agent, 'stop', {}, { ownJob: true })]) {
        const { agent, bot, prompts, said } = await chattyAgent(t);
        bot.emit('whisper', 'Steve', 'make it a barrel instead');
        await wait(10);
        assert.equal(await stop(agent), 'Agent stopped.');
        await wait(80);
        assert.equal(prompts.length, 1);
        assert.deepEqual(said, [['Steve', 'okay']]);
    }
});

// The same agent on native tools, keeping what its agent system is given.
function withAgentSystem(agent) {
    agent.agentSystem = new AgentSystem(agent);
    agent.agentSystem.stopEverything = source => { given.push([source, 'STOP']); return Promise.resolve(true); };
    const given = [];
    agent.agentSystem.assess = (source, message) => { given.push([source, message]); return Promise.resolve(false); };
    agent.prompter.use_brain = true;
    return given;
}

test('a Brain is given everything said in the cooldown, not only the last line', async t => {
    const { agent, bot } = await chattyAgent(t);
    const given = withAgentSystem(agent);
    bot.emit('whisper', 'Alex', 'I need a door');
    bot.emit('whisper', 'Steve', 'craft a chest');
    bot.emit('whisper', 'Steve', 'and put it by the well');
    await wait(80);
    assert.deepEqual(given, [['Steve', 'Alex: I need a door\ncraft a chest\nand put it by the well']]);
});

test('a plain stop does not wait on the cooldown, and what is said after it is still answered', async t => {
    const { agent, bot } = await chattyAgent(t);
    const given = withAgentSystem(agent);
    bot.emit('whisper', 'Steve', 'dig a tunnel');
    bot.emit('whisper', 'Steve', 'TestBot, stop!');
    await wait(5);
    assert.deepEqual(given, [['Steve', 'STOP']]);
    bot.emit('whisper', 'Steve', 'craft a chest instead');
    await wait(80);
    assert.deepEqual(given, [['Steve', 'STOP'], ['Steve', 'craft a chest instead']]);
});

test('chat in a batch reaches history even when a command comes while it is being answered', async t => {
    const { agent, bot, history, prompts } = await chattyAgent(t, { listen_cooldown: 20 });
    // Writing the first message to history is slow, so the command arrives in the middle of the batch.
    const gate = Promise.withResolvers();
    const add = agent.history.add;
    agent.history.add = (source, message) => {
        add(source, message);
        if (message === 'first') return gate.promise;
    };
    bot.emit('whisper', 'Alex', 'first');
    bot.emit('whisper', 'Steve', 'second');
    bot.emit('whisper', 'Alex', 'third');
    await wait(40);
    bot.emit('whisper', 'Steve', '!stats');
    gate.resolve();
    await wait(40);
    const chat = history.map(([source, message]) => `${source}: ${message}`);
    for (const line of ['Alex: first', 'Steve: second', 'Alex: third'])
        assert.ok(chat.includes(line), `${line} is in history`);
    assert.ok(prompts.length <= 1);
});

test('every player message passes the intake once, in the order it was said', async t => {
    const { agent, bot, history, prompts } = await chattyAgent(t, { listen_cooldown: 20 });
    const taken = [];
    const receive = agent.receiveMessage;
    assert.equal(typeof receive, 'function');
    agent.receiveMessage = function (source, message) {
        taken.push([source, message]);
        return receive.call(this, source, message);
    };
    bot.emit('whisper', 'Alex', 'one');
    bot.emit('whisper', 'Steve', 'two');
    bot.emit('whisper', 'Alex', 'three');
    await wait(60);
    assert.deepEqual(taken, [['Alex', 'one'], ['Steve', 'two'], ['Alex', 'three']]);
    assert.deepEqual(history.slice(0, 3), taken, 'each one is in history once, in order');
    assert.deepEqual(history.slice(3), [['TestBot', 'okay']]);
    assert.equal(prompts.length, 1, 'the batch is answered once');
    assert.deepEqual(prompts[0], ['Alex: one', 'Steve: two', 'Alex: three']);
});
