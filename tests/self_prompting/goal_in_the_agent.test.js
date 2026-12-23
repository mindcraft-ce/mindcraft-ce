// The agent's goal through the agent itself: its turns, its conversations and a restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import rootSettings from '../../settings.js';
import { setSettings } from '../../src/agent/settings.js';
import { Agent } from '../../src/agent/agent.js';
import { getCommand } from '../../src/agent/commands/index.js';
import { COMMANDS } from '../../src/agent/commands/points.js';
import convoManager from '../../src/agent/conversation.js';
import { kernelOf, runAlone } from '../../src/agent/framework/index.js';
import { selfPrompting } from '../../src/agent/self_prompting/index.js';
import { PAUSED } from '../../src/agent/self_prompter.js';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** An agent in the world with the self_prompting module on it, idle, that says and saves nothing. */
function agentWithGoals(t) {
    t.mock.method(console, 'log', () => {});
    t.after(() => setSettings({}));
    setSettings({ ...rootSettings, language: 'en', only_chat_with: [] });
    const agent = new Agent();
    agent.name = 'Andy';
    agent.shut_up = false;
    agent.isIdle = () => true;
    agent.actions = { currentActionLabel: '', executing: false, stop: () => Promise.resolve(), cancelResume() {} };
    agent.history = { add: () => Promise.resolve(), save: () => Promise.resolve(), getHistory: () => [] };
    agent.routeResponse = () => {};
    agent.openChat = () => {};
    agent.bot = Object.assign(new EventEmitter(), {
        modes: { behavior_log: '', flushBehaviorLog: () => '' },
        autoEat: { setOpts() {}, enableAuto() {}, eat: () => Promise.resolve(true) },
        food: 20,
        entity: { position: new Vec3(0, 64, 0) },
        entities: {},
    });
    const prompter = runAlone(selfPrompting, agent);
    t.after(() => kernelOf(agent)?.dispose());
    return { agent, prompter };
}

/** Has the agent's model answer every prompt with a command, so a goal's turn goes on until it is interrupted. */
function modelThatNeverStops(agent) {
    const model = { calls: 0 };
    agent.prompter = { promptConvo: async () => { model.calls++; await wait(2); return '!testLook'; } };
    kernelOf(agent).add({ name: 'looker', setup: ctx => {
        ctx.register(COMMANDS, { name: '!testLook', description: 'For this test.', perform: () => 'nothing new' });
    } });
    return model;
}

test('a goal\'s turn ends when the module is taken off the agent', async t => {
    const { agent, prompter } = agentWithGoals(t);
    const model = modelThatNeverStops(agent);
    prompter.start('gather wood');
    while (model.calls < 3) await wait(1);
    kernelOf(agent).remove('self_prompting');
    const atRemoval = model.calls;
    await wait(60);
    const after = model.calls;
    agent.shut_up = true; // whatever happened, the turn does not outlive the test
    assert.equal(after, atRemoval, 'the model is not asked again');
    assert.equal(prompter.loop_active, false);
});

test('a goal\'s turn ends too when the module goes while its message is still coming in', async t => {
    const { agent, prompter } = agentWithGoals(t);
    const model = modelThatNeverStops(agent);
    prompter.start('gather wood'); // the message waits on its translation before it is answered
    kernelOf(agent).remove('self_prompting');
    await wait(60);
    const calls = model.calls;
    agent.shut_up = true;
    assert.equal(calls, 0);
    assert.equal(prompter.loop_active, false);
});

/** Has the agent talk with another bot, Bob, with its goal waiting for the conversation to end. */
function goalWaitingOnBob(t, agent, prompter) {
    convoManager.convos = {};
    convoManager.activeConversation = null;
    convoManager.initAgent(agent);
    convoManager.updateAgents([{ name: 'Andy', in_game: true }, { name: 'Bob', in_game: true }]);
    t.after(() => {
        for (const convo of Object.values(convoManager.convos)) convo.clearTimer();
        convoManager._stopMonitor();
        convoManager.convos = {};
        convoManager.activeConversation = null;
        convoManager.updateAgents([]);
    });
    convoManager.startConversationFromOtherBot('Bob');
    prompter.setPromptPaused('gather wood');
}

/** Lets what waits on settled promises run, which mocked timers do not hold back. */
const settle = () => new Promise(resolve => setImmediate(resolve));

test('!stfu stops a goal that waits for a conversation, which would start again once the conversation ends', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
    const { agent, prompter } = agentWithGoals(t);
    agent.handleMessage = () => new Promise(() => {});
    goalWaitingOnBob(t, agent, prompter);
    await getCommand('!stfu', agent).perform(agent);
    assert.equal(prompter.isStopped(), true);
    t.mock.timers.tick(6000);
    await settle();
    assert.equal(prompter.isStopped(), true, 'nor is it started again after the conversation');
    assert.equal(prompter.loop_active, false);
});

test('a goal that waits for a conversation is taken up again once the conversation ends by itself', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
    const { agent, prompter } = agentWithGoals(t);
    agent.handleMessage = () => new Promise(() => {});
    goalWaitingOnBob(t, agent, prompter);
    convoManager.endConversation('Bob');
    t.mock.timers.tick(6000);
    await settle();
    assert.equal(prompter.isActive(), true);
});

const pausedGoal = { self_prompt: 'gather wood', self_prompting_state: PAUSED };

test('a goal saved while it waited for a conversation goes on after a restart that picks none up', async t => {
    const { agent, prompter } = agentWithGoals(t);
    const asked = [];
    agent.handleMessage = (source, message) => { asked.push(message); return message.includes('gather wood') ? new Promise(() => {}) : Promise.resolve(false); };
    t.mock.method(convoManager, 'inConversation', () => false);
    t.mock.method(convoManager, 'otherAgentInGame', () => false);
    await agent._setupEventHandlers({ ...pausedGoal, last_sender: 'Bob' }, 'You have restarted.');
    assert.equal(prompter.isActive(), true);
    assert.match(asked[0], /gather wood/, 'and it does not wait for the start-up message to be answered, as a running goal does not');
    assert.equal(asked[1], 'You have restarted.');
});

test('a goal saved while it waited for a conversation still waits when the restart picks that conversation up', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
    const { agent, prompter } = agentWithGoals(t);
    agent.handleMessage = () => new Promise(() => {});
    goalWaitingOnBob(t, agent, prompter);
    convoManager.convos = {};
    await agent._setupEventHandlers({ ...pausedGoal, last_sender: 'Bob' }, 'You have restarted.');
    assert.equal(convoManager.inConversation('Bob'), true);
    assert.equal(prompter.isPaused(), true);
    convoManager.endConversation('Bob');
    t.mock.timers.tick(6000);
    await settle();
    assert.equal(prompter.isActive(), true, 'and goes on when it ends');
});
