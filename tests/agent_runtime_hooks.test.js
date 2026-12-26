import test from 'node:test';
import assert from 'node:assert/strict';
import { Agent } from '../src/agent/agent.js';
import { setSettings } from '../src/agent/settings.js';

function conversationAgent(t) {
    setSettings({ language: 'en', max_commands: 3 });
    const agent = new Agent();
    const events = [];
    agent.name = 'TestBot';
    agent.actions = { executing: false, waiting: 0 };
    agent.blocked_actions = [];
    agent.bot = { modes: { flushBehaviorLog: () => '' } };
    agent.history = {
        add: async (role, content) => {
            await Promise.resolve();
            events.push(['add', role, content]);
            agent.turns = [...(agent.turns ?? []), { role: role === agent.name ? 'assistant' : 'user', content }];
        },
        save: () => { events.push(['save']); return Promise.resolve(); },
        getHistory: () => structuredClone(agent.turns ?? []),
    };
    agent.routeResponse = (source, content) => { events.push(['route', source, content]); return Promise.resolve(); };
    agent.prompter = { promptConvo: () => Promise.resolve('Hello player') };
    t.mock.method(console, 'log', () => {});
    return { agent, events };
}

test('a plain conversation reply is added to history and saved after it is routed', async t => {
    const { agent, events } = conversationAgent(t);
    assert.equal(await agent.handleMessage('Player', 'hello'), false);
    const routed = events.findIndex(event => event[0] === 'route' && event[2] === 'Hello player');
    const added = events.findIndex(event => event[0] === 'add' && event[2] === 'Hello player');
    const saved = events.findIndex((event, index) => event[0] === 'save' && index > routed && index > added);
    assert.ok(routed >= 0);
    assert.ok(added >= 0);
    assert.ok(saved > routed && saved > added, 'history is saved after the reply is recorded and routed');
    assert.equal(agent.isIdle(), true);
    assert.equal(await agent.handleMessage('Player', 'again').then(() => agent.turns.at(-1).content), 'Hello player');
});

test('isIdle is false while an action is waiting to take over', () => {
    const agent = new Agent();
    agent.actions = { executing: false, waitingToStart: true };
    assert.equal(agent.isIdle(), false);
    agent.actions.waitingToStart = false;
    assert.equal(agent.isIdle(), true);
});
