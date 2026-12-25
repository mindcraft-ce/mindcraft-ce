// A death in Brain mode: once the bot is back, the Brain is asked what comes next, unless a player stopped the bot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Agent } from '../src/agent/agent.js';
import { AgentSystem } from '../src/agent/agents/system.js';
import { executeTool } from '../src/agent/commands/tool_registry.js';
import { setSettings } from '../src/agent/settings.js';

/**
 * An agent in Brain mode that is in the world, on a clock of its own. The Brain answers every request with `wait`, and
 * the Task never finishes a request. `asked` has the whole conversation of each request to the Brain.
 */
function setup(t) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    setSettings({ agent_max_steps: 8, agent_max_tool_calls: 10, max_messages: 100, tool_narration: 'none', language: 'en', only_chat_with: [] });
    const asked = [], never = () => new Promise(() => {});
    const agent = new Agent();
    Object.assign(agent, {
        name: 'Andy',
        bot: Object.assign(new EventEmitter(), {
            entity: { position: { x: 1, y: 64, z: -3 } }, game: { dimension: 'overworld' }, inventory: { items: () => [] },
            clearControlStates() {}, pathfinder: { stop() {} }, modes: { unPauseAll() {}, flushBehaviorLog: () => '', update: () => Promise.resolve() },
        }),
        blocked_actions: [],
        actions: { cancelResume() {}, resumeAction() {}, stop: () => Promise.resolve(), currentActionLabel: '' },
        memory_bank: { rememberPlace() {} },
        history: { add: () => Promise.resolve(), save: () => Promise.resolve(), getHistory: () => [] },
        routeResponse: () => Promise.resolve(), openChat: () => Promise.resolve(),
        prompter: { use_brain: true, profile: { use_rp_agent: false, tool_narration: 'none' }, replaceStrings: text => Promise.resolve(text),
            handleRequest: (_role, messages) => { asked.push(structuredClone(messages)); return Promise.resolve(['', [{ id: `wait-${asked.length}`, name: 'wait', arguments: {} }]]); },
            requestTools: never, selectTaskModel: () => null },
    });
    const system = agent.agentSystem = new AgentSystem(agent);
    system.onSpawn();
    agent.startEvents();
    const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
    const pass = async seconds => { for (let i = 0; i < seconds; i++) { t.mock.timers.tick(1000); await settle(); } };
    const die = async (killer = 'Zombie') => {
        agent.bot.emit('death');
        if (killer) await agent.bot.listeners('messagestr')[0](`Andy was slain by ${killer}`, 'system', { translate: 'death.attack.mob' });
        await settle();
    };
    const respawn = async () => { agent.bot.emit('spawn'); await settle(); };
    return { agent, system, asked, die, respawn, pass };
}
const count = (messages, words) => messages.filter(message => message.content.includes(words)).length;

test('a death wakes the Brain once the bot is back, with the job it cut short, and what the server said told once', async t => {
    const { system, asked, die, respawn, pass } = setup(t);
    system.brain.goals.addGoal('armor', 'a set of diamond armor');
    await system.startDirective({ objective: 'Mine three diamonds' }, 'Player');
    await die();
    assert.equal(system.lastDirective.outcome, 'died');
    await pass(20);
    assert.equal(asked.length, 0, 'a dead bot can do nothing');
    await respawn();
    await pass(10);
    assert.equal(asked.length, 1);
    const news = asked[0].at(-1).content;
    assert.match(news, /^Player: \[Supervision event\] You died, and are back\./);
    assert.match(news, /Mine three diamonds/);
    assert.match(news, /armor/);
    assert.equal(count(asked[0], 'slain by Zombie'), 1);
});

test('deaths one after another make one request, with the job that was in hand last', async t => {
    const { system, asked, die, respawn, pass } = setup(t);
    await system.startDirective({ objective: 'Mine three diamonds' }, 'Player');
    await die('Zombie');
    await respawn();
    await pass(2);
    system.task.is_running = false; // the cancelled job has ended
    system.activeTask = null;
    await system.startDirective({ objective: 'Build a shelter' }, 'Player');
    for (const killer of ['Skeleton', 'Creeper']) {
        await die(killer);
        await respawn();
        await pass(2);
    }
    assert.equal(asked.length, 0);
    await pass(10);
    assert.equal(asked.length, 1);
    assert.match(asked[0].at(-1).content, /3 times in a row/);
    assert.match(asked[0].at(-1).content, /cut short: Build a shelter/);
    for (const killer of ['Zombie', 'Skeleton', 'Creeper']) assert.equal(count(asked[0], `slain by ${killer}`), 1);
});

test('a bot that keeps dying is asked about all the same, and not at each death', async t => {
    const { asked, die, respawn, pass } = setup(t);
    for (let i = 0; i < 8; i++) { await die(); await respawn(); await pass(4); }
    assert.ok(asked.length >= 1 && asked.length <= 3, `${asked.length} requests in 32 s of dying`);
});

test('a server that says nothing of a death still has the Brain asked', async t => {
    const { asked, die, respawn, pass } = setup(t);
    await die(null);
    await respawn();
    await pass(10);
    assert.equal(asked.length, 1);
});

test('a spawn without a death, such as a change of dimension, asks nothing', async t => {
    const { asked, respawn, pass } = setup(t);
    await respawn();
    await pass(30);
    assert.equal(asked.length, 0);
});

test('a job given before the Brain was asked goes on undisturbed', async t => {
    const { system, asked, die, respawn, pass } = setup(t);
    await die();
    await respawn();
    await system.startDirective({ objective: 'Follow the player' }, 'Player');
    await pass(30);
    assert.equal(asked.length, 0);
    assert.equal(system.currentDirective.objective, 'Follow the player');
});

test('after a player\'s stop, however it came, a death asks nobody until someone speaks to the bot', async t => {
    const stops = {
        'a plain stop': ({ system }) => system.handleMessage('Player', 'stop'),
        '!stop': ({ agent }) => agent.runUserCommand('Player', '!stop', () => Promise.resolve()),
        '!stfu': ({ agent }) => { agent.shutUp(); },
        'the MindServer page': ({ agent }) => executeTool(agent, 'stop'),
    };
    for (const [way, stop] of Object.entries(stops)) {
        const work = setup(t), { agent, system, asked, die, respawn, pass } = work;
        agent.clearBotLogs = () => {};
        system.brain.goals.addGoal('armor', 'a set of diamond armor');
        await system.startDirective({ objective: 'Mine three diamonds' }, 'Player');
        await stop(work);
        await die();
        await respawn();
        await pass(30);
        assert.equal(asked.length, 0, way);
        await system.handleMessage('Player', 'go on then');
        assert.equal(asked.length, 1, way);
        await die();
        await respawn();
        await pass(10);
        assert.equal(asked.length, 2, `${way}: a new request ends the hold`);
        t.mock.timers.reset();
    }
});

test('a stop between the death and the question ends that too, and holds over a restart', async t => {
    const { system, asked, die, respawn, pass } = setup(t);
    await die();
    await respawn();
    await pass(1);
    await system.handleMessage('Player', 'stop');
    await pass(30);
    assert.equal(asked.length, 0);
    const saved = system.snapshot();
    system.held = false;
    system.restore(saved);
    system.onSpawn();
    await die();
    await respawn();
    await pass(30);
    assert.equal(asked.length, 0);
});

test('players talking to each other do not undo a stop, and a word to the bot does', async t => {
    const { agent, system, asked, die, respawn, pass } = setup(t);
    let addressed = 0;
    agent.decisions = { enabled: true, config: { min_probability: 0.8 }, triage: () => Promise.resolve({ addressed }) };
    await system.handleMessage('Steve', 'stop');
    await system.handleMessage('Alex', 'hey Bob, nice house');
    await die();
    await respawn();
    await pass(30);
    assert.equal(asked.length, 0);
    addressed = 1;
    await system.handleMessage('Alex', 'build one too');
    await die();
    await respawn();
    await pass(10);
    assert.equal(asked.length, 2);
});
