import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Agent } from '../src/agent/agent.js';
import { setSettings } from '../src/agent/settings.js';
import { AgentSystem } from '../src/agent/agents/system.js';
import { History } from '../src/agent/history.js';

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

    assert.deepEqual(events, ['cancel resume', 'stop', ['last_death_position', 1, 64, -3], 'save', 'save']);
    assert.equal(agent.agentSystem.generation, 1);
    assert.equal(history[0].role, 'system');
    assert.match(history[0].content, /Andy was killed/);
    assert.deepEqual(agent.agentSystem.brain.message_history, history);
});

// An agent on text commands whose model answers with what `answer(number)` gives for each request.
function textAgent(answer) {
    setSettings({ language: 'en', max_commands: 4, show_command_syntax: 'full' });
    const agent = new Agent();
    const replies = [];
    let requests = 0, stops = 0;
    Object.assign(agent, {
        name: 'Andy',
        bot: Object.assign(new EventEmitter(), {modes: {flushBehaviorLog: () => ''}}),
        actions: { stop: async () => { stops++; }, cancelResume() {} },
        self_prompter: { isActive: () => false, shouldInterrupt: () => false, handleUserPromptedCmd() {} },
        history: {add: async () => {}, save() {}, getHistory: () => []},
        routeResponse: (_source, text) => replies.push(text),
        prompter: { promptConvo: async () => answer(++requests) }
    });
    return { agent, replies, stops: () => stops };
}

test('a model on text commands that stops the bot goes on with what the player asked', async () => {
    const { agent, replies, stops } = textAgent(number => number === 1 ? 'Okay. !stop' : 'Now for the chest.');
    await agent.handleMessage('Player', 'Cancel the mining, then craft a chest.', 4);
    assert.equal(stops(), 1);
    assert.deepEqual(replies, ['Okay. !stop', 'Now for the chest.']);
});

test('a model\'s stop on text commands leaves an answer that began after it alone', async () => {
    const first = Promise.withResolvers(), second = Promise.withResolvers();
    const { agent, replies } = textAgent(number => [null, first.promise, second.promise, 'Stopped.'][number]);
    const stopping = agent.handleMessage('Player', 'Stop mining.', 4);
    await new Promise(resolve => setImmediate(resolve));
    const later = agent.handleMessage('Player', 'What time is it?', 4);
    await new Promise(resolve => setImmediate(resolve));
    first.resolve('!stop');
    await stopping;
    second.resolve('It is noon.');
    await later;
    assert.deepEqual(replies, ['!stop', 'Stopped.', 'It is noon.']);
});

test('a legacy stop ends the turn already pending, and its own once it has no more to say', async () => {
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

    assert.equal(requests, 3);
    assert.equal(stops, 1);
    assert.ok(!replies.includes('Starting the earlier task.'));
});

test('a stop signal saves the history and exits cleanly, so the process is not restarted', async t => {
    for (const signal of ['SIGINT', 'SIGTERM']) {
        const agent = new Agent();
        const events = [];
        Object.assign(agent, {
            name: 'Andy',
            spawned: true,
            bot: { chat: message => events.push(['chat', message]) },
            history: {
                add: async (role, msg) => { events.push(['add', role, msg]); },
                save: async () => { events.push('save'); }
            }
        });
        const proc = new EventEmitter();
        t.mock.method(console, 'error', () => {});
        t.mock.method(process, 'exit', code => { events.push(['exit', code]); });
        agent.exitOnStopSignals(proc);
        proc.emit(signal);
        // The exit follows when the modules have ended.
        await agent._exiting;
        assert.deepEqual(events, [['add', 'system', `Stopped (${signal}).`], ['chat', 'Exiting.'], 'save', ['exit', 0]], signal);
        assert.equal(proc.listenerCount(signal), 0, 'handled once');
        t.mock.restoreAll();
    }
});

test('a stop signal before the bot spawned ends the modules and exits, with no history to save', async t => {
    const agent = new Agent();
    const events = [];
    Object.assign(agent, { name: 'Andy', spawned: false, history: { add: async () => events.push('add'), save: async () => events.push('save') } });
    t.mock.method(process, 'exit', code => { events.push(['exit', code]); });
    const proc = new EventEmitter();
    agent.exitOnStopSignals(proc);
    proc.emit('SIGINT');
    await agent._exiting;
    assert.deepEqual(events, [['exit', 0]]);
});

function disconnectingAgent(t, spawned) {
    const agent = new Agent();
    const events = [];
    Object.assign(agent, {
        name: 'Andy',
        spawned,
        bot: { chat() {} },
        history: {
            add: async (role, msg) => { events.push(['add', role, msg]); },
            save: async () => { events.push('save'); }
        }
    });
    t.mock.method(console, 'error', () => {});
    t.mock.method(process, 'exit', code => { events.push(['exit', code]); });
    return { agent, events };
}

test('a kick after spawning saves the history before the process exits', async t => {
    const { agent, events } = disconnectingAgent(t, true);

    agent.onDisconnect('Kicked', 'You logged in from another location');
    await agent.onDisconnect('Disconnected', 'socketClosed');

    assert.deepEqual(events.filter(e => e === 'save'), ['save']);
    assert.ok(events.indexOf('save') < events.findIndex(e => e[0] === 'exit'));
    assert.deepEqual(events.filter(e => e[0] === 'exit'), [['exit', 1]]);
});

test('a failed login exits without writing over the saved history', async t => {
    const { agent, events } = disconnectingAgent(t, false);

    await agent.onDisconnect('Kicked', 'You are not white-listed on this server!');

    assert.deepEqual(events, [['exit', 1]]);
});

test('a kick at the summary threshold saves the turns still waiting to be summarized', async t => {
    const root = process.cwd();
    const dir = mkdtempSync(path.join(tmpdir(), 'ce-disconnect-history-'));
    process.chdir(dir);
    t.after(() => { process.chdir(root); rmSync(dir, {recursive: true, force: true}); });
    const agent = new Agent();
    Object.assign(agent, {
        name: 'Andy',
        spawned: true,
        bot: { chat() {} },
        // The summary is still being written when the process exits.
        prompter: { promptMemSaving: () => new Promise(() => {}) },
        self_prompter: { state: 'stopped', isStopped: () => true }
    });
    agent.history = new History(agent);
    agent.history.max_messages = 15; // the default in settings.js; the disconnect note is the 15th turn
    for (let i = 1; i < agent.history.max_messages; i++)
        await agent.history.add(i % 2 ? 'Player' : 'Andy', `turn ${i}`);
    const before = agent.history.getHistory();
    assert.equal(before.length, 14);
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'error', () => {});
    t.mock.method(process, 'exit', () => {});

    const exiting = agent.onDisconnect('Kicked', 'You logged in from another location');

    const saved = JSON.parse(readFileSync(agent.history.memory_fp, 'utf8'));
    // Stored turns keep when they were added; the model-facing history carries only role and content.
    assert.deepEqual(saved.turns.slice(0, -1).map(({time, ...turn}) => turn), before);
    assert.ok(saved.turns.slice(0, -1).every(turn => Number.isFinite(turn.time)));
    assert.equal(saved.turns.at(-1).role, 'system');
    assert.match(saved.turns.at(-1).content, /another location/);
    await exiting;
});

test('clearing chat discards pending summaries without dropping newly added turns', async t => {
    const root = process.cwd();
    const dir = mkdtempSync(path.join(tmpdir(), 'ce-clear-history-'));
    process.chdir(dir);
    t.after(() => { process.chdir(root); rmSync(dir, {recursive: true, force: true}); });
    const oldSummary = Promise.withResolvers();
    const newSummary = Promise.withResolvers();
    let requests = 0;
    const history = new History({
        name: 'Andy',
        prompter: {promptMemSaving: () => (requests++ === 0 ? oldSummary.promise : newSummary.promise)},
        self_prompter: {state: 'stopped', isStopped: () => true},
    });
    history.max_messages = 2;
    await history.add('Player', 'old turn');
    await history.add('Andy', 'old answer');
    history.clear();
    await history.save();
    assert.deepEqual(JSON.parse(readFileSync(history.memory_fp, 'utf8')).turns, []);

    await history.add('Player', 'new turn');
    await history.add('Andy', 'new answer');
    oldSummary.resolve('cleared material');
    await history.save();
    const saved = JSON.parse(readFileSync(history.memory_fp, 'utf8'));
    assert.equal(saved.memory, '');
    assert.deepEqual(saved.turns.map(turn => turn.content), ['Player: new turn', 'new answer']);
    newSummary.resolve('new material');
    await history.compacting;
    assert.equal(history.memory, 'new material');
});
