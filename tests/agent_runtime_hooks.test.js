import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { Agent } from '../src/agent/agent.js';
import { setSettings } from '../src/agent/settings.js';

function conversationAgent(t) {
    setSettings({ language: 'en', max_commands: 3 });
    const agent = new Agent();
    const events = [];
    agent.name = 'TestBot';
    agent.actions = { executing: false, waiting: 0 };
    agent.blocked_actions = [];
    agent.self_prompter = { isActive: () => false, shouldInterrupt: () => false, handleUserPromptedCmd: () => {} };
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

test('auto-eat waits for fights and nearby hostiles but still feeds a starving bot', async () => {
    const agent = new Agent();
    agent.name = 'TestBot';
    agent.shut_up = false;
    agent.actions = { currentActionLabel: '' };
    agent.self_prompter = { isActive: () => false };
    const bot = new EventEmitter();
    let ate = 0;
    Object.assign(bot, {
        modes: { behavior_log: '', flushBehaviorLog: () => '' },
        autoEat: {
            setOpts() {},
            enableAuto() {},
            async eat() { await Promise.resolve(); ate++; return true; },
        },
        food: 20,
        in_combat: false,
        entity: { position: new Vec3(0, 64, 0) },
        entities: {},
    });
    bot.entities[0] = bot.entity;
    agent.bot = bot;
    await agent._setupEventHandlers(null, null, 'note');

    bot.in_combat = true;
    assert.equal(await bot.autoEat.eat(), false, 'no meal in a fight');
    assert.equal(ate, 0);

    bot.in_combat = false;
    bot.entities[1] = { id: 1, name: 'zombie', type: 'hostile', metadata: {}, position: new Vec3(1, 64, 0) };
    assert.equal(await bot.autoEat.eat(), false, 'no meal with a hostile in reach');
    assert.equal(ate, 0);

    bot.entities = { 0: bot.entity };
    agent.actions.currentActionLabel = 'action:attack';
    assert.equal(await bot.autoEat.eat(), false, 'no meal during an attack');
    assert.equal(ate, 0);

    agent.actions.currentActionLabel = '';
    bot.food = 5;
    bot.in_combat = true;
    assert.equal(await bot.autoEat.eat(), true, 'a starving bot eats all the same');
    assert.equal(ate, 1);
    bot.in_combat = false;
    bot.food = 20;
    assert.equal(await bot.autoEat.eat(), true);
    assert.equal(ate, 2);
});
