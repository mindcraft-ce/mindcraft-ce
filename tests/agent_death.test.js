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

    agent.bot.emit('death');
    const [listener] = agent.bot.listeners('messagestr');
    await listener('Andy was killed', 'system', { translate: 'death.attack.generic' });

    assert.deepEqual(events, ['cancel resume', 'stop', ['last_death_position', 1, 64, -3], 'save']);
    assert.equal(agent.agentSystem.generation, 1);
    assert.equal(history[0].role, 'system');
    assert.match(history[0].content, /Andy was killed/);
    assert.deepEqual(agent.agentSystem.brain.message_history, history);
});
