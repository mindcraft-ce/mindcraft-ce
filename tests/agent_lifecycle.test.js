import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { Agent } from '../src/agent/agent.js';
import { AgentSystem } from '../src/agent/agents/system.js';

test('a native agent records its death without starting a new action loop', async t => {
    const agent = new Agent();
    const events = [];
    const history = [];
    Object.assign(agent, {
        name: 'Andy',
        bot: Object.assign(new EventEmitter(), {
            entity: { position: { x: 1, y: 64, z: -3 } },
            game: { dimension: 'overworld' },
            clearControlStates() {},
            pathfinder: { stop() {} },
            modes: { unPauseAll() {} }
        }),
        prompter: { use_brain: true },
        actions: {
            cancelResume: () => events.push('cancel resume'),
            stop: async () => { events.push('stop'); }
        },
        npc: { init() {} },
        memory_bank: { rememberPlace: (...args) => events.push(args) },
        history: {
            add: async (role, note) => { history.push({ role, content: note }); },
            save: async () => { events.push('save'); }
        },
        handleMessage: async () => { events.push('model request'); }
    });
    agent.agentSystem = new AgentSystem(agent);
    t.mock.method(globalThis, 'setTimeout', () => {});
    agent.startEvents();
    t.mock.restoreAll();

    agent.bot.lastDamageTime = Date.now();
    agent.bot.lastDamageTaken = 20;
    agent.bot.emit('death');
    // The hit that killed the bot is no danger to it once it has respawned.
    assert.equal(agent.bot.lastDamageTime, 0);
    assert.equal(agent.bot.lastDamageTaken, 0);
    const [listener] = agent.bot.listeners('messagestr');
    await listener('Andy was killed', 'system', { translate: 'death.attack.generic' });

    assert.deepEqual(events, ['cancel resume', 'stop', ['last_death_position', 1, 64, -3], 'save']);
    assert.equal(agent.agentSystem.generation, 1);
    assert.equal(history[0].role, 'system');
    assert.match(history[0].content, /Andy was killed/);
    assert.deepEqual(agent.agentSystem.brain.message_history, history);
});

test('a legacy stop ends the command chain and suppresses an already pending turn', async () => {
    const agent = new Agent();
    const replies = [];
    let stops = 0;
    let requests = 0;
    let finishPrevious;
    let announcePrevious;
    const previousStarted = new Promise(resolve => { announcePrevious = resolve; });
    Object.assign(agent, {
        name: 'Andy',
        bot: Object.assign(new EventEmitter(), {modes: {flushBehaviorLog: () => ''}}),
        checkTaskDone: async () => {},
        actions: {
            stop: async () => { stops++; },
            cancelResume() {}
        },
        self_prompter: {
            isActive: () => false,
            shouldInterrupt: () => false,
            handleUserPromptedCmd() {}
        },
        history: {add: async () => {}, save() {}, getHistory: () => []},
        routeResponse: (_source, text) => replies.push(text),
        prompter: {
            async promptConvo() {
                requests++;
                if (requests === 1) {
                    announcePrevious();
                    return new Promise(resolve => { finishPrevious = resolve; });
                }
                return '!stop';
            }
        }
    });

    const previous = agent.handleMessage('Player', 'Follow me.', 4);
    await previousStarted;
    await agent.handleMessage('Player', 'Stop.', 4);
    finishPrevious('Starting the earlier task.');
    await previous;

    assert.equal(requests, 2);
    assert.equal(stops, 1);
    assert.ok(!replies.includes('Starting the earlier task.'));
});
