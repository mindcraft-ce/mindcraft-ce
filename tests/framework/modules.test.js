// The agent's list of modules, and how the agent starts and ends them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Agent } from '../../src/agent/agent.js';
import { MODULES, listModules, startModules, endModules } from '../../src/agent/modules.js';
import { createKernel, kernelOf } from '../../src/agent/framework/index.js';
import { startTickPhase } from '../../src/utils/tick.js';

const quiet = { log() {}, warn() {}, error() {} };
/** Settings with every module off. */
const ALL_OFF = { fair_play: 'off', world_memory: false, smelting: false, owner_notes: false, situation: false, allow_vision: false, render_bot_view: false, live_log: false };
/** The modules every agent has, with those between them that a test turns on, in the order of the list. */
const always = (...names) => MODULES.map(module => module.name).filter(name => ['self_prompting', 'tick_reflexes', 'page_controls', ...names].includes(name));

test('the modules are listed in the order they are set up in', () => {
    assert.deepEqual(MODULES.map(module => module.name), ['self_prompting', 'vision', 'tick_reflexes', 'world_memory', 'fair_play', 'smelting', 'owner_notes', 'situation', 'page_controls', 'render_bot_view', 'live_log']);
    for (const module of MODULES) assert.ok(Object.isFrozen(module) && module.about, `${module.name} is a checked manifest that says what it does`);
});

test('each module is off until its setting turns it on, but for the ones every agent has', () => {
    const on = config => MODULES.filter(module => !module.enabled || module.enabled(config, {})).map(module => module.name);
    // Self-prompting and the tick reflexes are every agent's: no setting turns them off. So is what the MindServer page
    // can ask.
    assert.deepEqual(on(ALL_OFF), always());
    assert.deepEqual(on({}), always());
    assert.deepEqual(on({ ...ALL_OFF, world_memory: true }), always('world_memory'));
    assert.deepEqual(on({ ...ALL_OFF, fair_play: 'strict' }), always('fair_play'));
    assert.deepEqual(on({ ...ALL_OFF, allow_vision: true }), always('vision'));
    assert.deepEqual(on({ ...ALL_OFF, smelting: true }), always('smelting'));
    assert.deepEqual(on({ ...ALL_OFF, owner_notes: true }), always('owner_notes'));
    assert.deepEqual(on({ ...ALL_OFF, situation: true }), always('situation'));
    // The camera draws dark places lit, so fair play's limit on sight turns it off.
    assert.deepEqual(on({ allow_vision: true, fair_play: 'strict' }), always('fair_play'));
    assert.deepEqual(on({ ...ALL_OFF, live_log: true }), always('live_log'));
    // A profile can turn a module on or off for its own agent.
    const [worldMemory, fairPlay] = ['world_memory', 'fair_play'].map(name => MODULES.find(module => module.name === name));
    assert.equal(fairPlay.enabled({ fair_play: 'off' }, { fair_play: 'strict' }), true);
    assert.equal(fairPlay.enabled({ fair_play: 'strict' }, { fair_play: 'off' }), false);
    assert.equal(worldMemory.enabled({ world_memory: false }, { world_memory: true }), true);
    assert.equal(worldMemory.enabled({ world_memory: true }, { world_memory: false }), false);
});

test('the list an agent runs is the built-in modules, then its extra modules', async () => {
    assert.deepEqual(await listModules({}), [...MODULES]);
    await assert.rejects(listModules({ extra_modules: ['../settings'] }), /is not a module's name/);
});

test('starting the modules gives the agent a kernel, found from the agent and its bot, that follows the bot', () => {
    const seen = [];
    const bot = Object.assign(new EventEmitter(), { game: { dimension: 'overworld' } });
    startTickPhase(bot, 'late'); // as initBot does: the tick reflexes run from it
    const agent = { name: 'andy', bot, prompter: { profile: { name: 'andy' } } };
    const kernel = startModules(agent, [...MODULES, { name: 'watch', setup: ctx => {
        seen.push(['setup', ctx.profile.name]);
        ctx.at('plugins', () => seen.push('plugins'));
        ctx.at('scope', (life, scope) => seen.push(scope));
    } }], { config: { ...ALL_OFF, world_id: 'home' } });
    assert.equal(kernelOf(agent), kernel);
    assert.equal(kernelOf(bot), kernel);
    assert.deepEqual(kernel.modules.filter(module => module.on).map(module => module.name), [...always(), 'watch']);
    bot.emit('inject_allowed');
    bot.emit('spawn');
    assert.deepEqual(seen, [['setup', 'andy'], 'plugins', 'world:home/overworld']);
    kernel.dispose();
});

test('a module that fails to set up stops the start', () => {
    const agent = { name: 'andy', bot: new EventEmitter(), prompter: { profile: {} } };
    assert.throws(() => startModules(agent, [{ name: 'broken', setup() { throw new Error('no book'); } }], { config: ALL_OFF }),
        /Module "broken" failed to set up: no book/);
});

test('the agent exits only once its modules have ended, with the first exit code asked for', async t => {
    const events = [];
    const agent = new Agent();
    agent.name = 'Andy';
    createKernel({ agent, log: quiet }).add({ name: 'saver', setup: ctx => ctx.at('end', async () => {
        await new Promise(resolve => setTimeout(resolve, 10));
        events.push('saved');
    }) });
    t.mock.method(process, 'exit', code => { events.push(['exit', code]); });
    const exiting = agent.exit(0);
    agent.exit(1);
    assert.deepEqual(events, []);
    await exiting;
    assert.deepEqual(events, ['saved', ['exit', 0]]);
});

test('a module that fails at a spawn ends the agent through its exit: the history and the other modules are saved first', async t => {
    for (const fails of [() => { throw new Error('no map'); }, () => Promise.reject(new Error('no map'))]) {
        const events = [];
        const agent = new Agent();
        const bot = Object.assign(new EventEmitter(), { game: { dimension: 'overworld' } });
        Object.assign(agent, {
            name: 'Andy', bot, prompter: { profile: {} }, spawned: true,
            history: { add: (role, msg) => { events.push(['add', role, msg]); return Promise.resolve(); }, save: () => { events.push('save'); return Promise.resolve(); } },
        });
        t.mock.method(console, 'error', () => {});
        t.mock.method(process, 'exit', code => { events.push(['exit', code]); });
        startModules(agent, [
            { name: 'saver', setup: ctx => ctx.at('end', () => { events.push('saved'); }) },
            { name: 'broken', setup: ctx => ctx.at('spawn', fails) },
        ], { config: ALL_OFF });
        bot.emit('spawn'); // thrown here, it would land in mineflayer's event, and end the process unsaved
        await new Promise(resolve => setImmediate(resolve));
        await agent._exiting;
        assert.deepEqual(events.slice(1), ['save', 'saved', ['exit', 1]]);
        assert.match(events[0][2], /A module failed: Module "broken" failed at "spawn": no map/);
        t.mock.restoreAll();
    }
});

test('a module that reaches the exit again from its own end waits for the same exit, and its code does not get in first', async t => {
    const events = [];
    const agent = new Agent();
    agent.name = 'Andy';
    createKernel({ agent, log: quiet }).add({ name: 'hasty', setup: ctx => ctx.at('end', () => { events.push('ended'); agent.exit(1); }) });
    t.mock.method(process, 'exit', code => { events.push(['exit', code]); });
    await agent.exit(0);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, ['ended', ['exit', 0]]);
});

test('a process that goes without the agent\'s exit still tells the modules of the end, once', async t => {
    const saver = events => ({ name: 'saver', setup: ctx => ctx.at('end', () => { events.push('saved'); }) });
    // An uncaught error, or a process.exit somewhere else: nothing is waited for, and what is done at once is done.
    const events = [];
    const agent = new Agent();
    agent.name = 'Andy';
    createKernel({ agent, log: quiet }).add(saver(events));
    const proc = new EventEmitter();
    agent.endModulesOnExit(proc);
    proc.emit('exit', 1);
    assert.deepEqual(events, ['saved'], 'by the time the event has been handled');

    // After the agent's own exit the end has come already.
    const later = [];
    const other = new Agent();
    other.name = 'Steve';
    createKernel({ agent: other, log: quiet }).add(saver(later));
    t.mock.method(process, 'exit', code => { later.push(['exit', code]); });
    other.endModulesOnExit(proc);
    await other.exit(0);
    proc.emit('exit', 0);
    assert.deepEqual(later, ['saved', ['exit', 0]]);
    // An agent that never got its modules has nothing to end.
    const bare = new Agent();
    bare.endModulesOnExit(proc);
    proc.emit('exit', 1);
});

test('a real process that dies of an uncaught error has told its modules of the end', async () => {
    const root = fileURLToPath(new URL('../..', import.meta.url));
    const src = file => JSON.stringify(new URL(`../../src/agent/${file}`, import.meta.url).href);
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'uncaught-')), 'saved.txt');
    const code = `
        import { writeFileSync } from 'node:fs';
        import { Agent } from ${src('agent.js')};
        import { createKernel } from ${src('framework/index.js')};
        const agent = new Agent();
        agent.name = 'Andy';
        createKernel({ agent }).add({ name: 'saver', setup: ctx => ctx.at('end', () => writeFileSync(${JSON.stringify(file)}, 'saved')) });
        agent.endModulesOnExit();
        setTimeout(() => { throw new Error('the roof fell in'); }, 0);`;
    const { error, stderr } = await new Promise(resolve => {
        execFile(process.execPath, ['--input-type=module', '-e', code], { cwd: root, timeout: 60000, killSignal: 'SIGKILL' },
            (error, stdout, stderr) => resolve({ error, stderr }));
    });
    assert.equal(error?.code, 1, `the process ends as an uncaught error ends it\n${stderr}`);
    assert.match(stderr, /the roof fell in/);
    assert.equal(readFileSync(file, 'utf8'), 'saved');
});

test('once the agent is exiting, the action running is stopped and none is resumed', async t => {
    const events = [];
    const agent = new Agent();
    agent.name = 'Andy';
    agent.actions = { cancelResume: () => events.push('no resume'), stop: () => { events.push('stopped'); return Promise.resolve(); } };
    createKernel({ agent, log: quiet }).add({ name: 'saver', setup: ctx => ctx.at('end', () => { events.push('saved'); }) });
    t.mock.method(process, 'exit', code => { events.push(['exit', code]); });
    await agent.exit(0);
    assert.deepEqual(events, ['no resume', 'stopped', 'saved', ['exit', 0]]);
});

test('an agent with no modules has nothing to wait for at the end', async () => {
    await endModules({ name: 'andy' });
    await endModules(new Agent());
});
