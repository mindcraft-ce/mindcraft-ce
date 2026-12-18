// Sessions, firehose, bot history and MindServer status over the socket, with a stand-in for agent processes.
// The working folders live in a temporary directory so no bot data is written into the repository.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, utimesSync, rmSync, mkdtempSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { io as connect } from 'socket.io-client';
import * as sessions from '../src/mindcraft/sessions.js';
import * as mindserver from '../src/mindcraft/mindserver.js';

for (const method of ['log', 'warn', 'error']) console[method] = () => {};
const savedToken = process.env.MINDCRAFT_CONTROL_TOKEN;
const savedHost = process.env.MINDCRAFT_BIND_HOST;
delete process.env.MINDCRAFT_CONTROL_TOKEN;
delete process.env.MINDCRAFT_BIND_HOST;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const root = mkdtempSync(path.join(tmpdir(), 'ce-mindserver-sessions-'));
const bots = path.join(root, 'bots');
const saves = path.join(root, 'sessions');
sessions.setDirs({ bots, sessions: saves });
const write = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
const read = file => readFileSync(file, 'utf8');
const botDir = name => path.join(bots, name);
const WORLD = { host: '127.0.0.1', port: 25565, minecraft_version: 'auto', auth: 'offline' };
const settingsFor = (name, more = {}) => ({
    ...WORLD, base_profile: 'survival', init_message: 'Say hello.',
    profile: { name, model: 'test-model', modes: { self_preservation: true } }, ...more,
});
function botFiles(name, memory = 'first') {
    write(path.join(botDir(name), 'memory.json'), JSON.stringify({ memory }));
    write(path.join(botDir(name), 'histories/one.json'), '[]');
    write(path.join(botDir(name), 'output.log'), 'started\n');
}

let tokenCounter = 0;
const tokens = new Map();
const control = {
    created: [], destroyed: [],
    processes: new Map(),
    getAgentProcess(name) { return this.processes.get(name); },
    startAgent() {},
    stopAgent() {},
    setRestartMessage() {},
    async createAgent(settings, options) {
        this.created.push({ ...JSON.parse(JSON.stringify(settings)), options });
        const name = settings.profile.name;
        if (name === 'broken') return { success: false, error: 'no such server' };
        const token = tokens.get(name) ?? `agent-token-${name}-${++tokenCounter}`;
        tokens.set(name, token);
        mindserver.registerAgent(settings, 3200 + tokenCounter, token);
        return { success: true, error: null };
    },
    async destroyAgentAndWait(name) { this.destroyed.push(name); },
};

const server = mindserver.createMindServer(false, 0, {
    bots_dir: bots, sessions_dir: saves, agent_control: control, autosave_ms: 50,
});
await once(server, 'listening');
const PORT = server.address().port;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const socket = connect(ORIGIN, { transports: ['websocket'], reconnection: false });
await once(socket, 'connect');
const ask = (event, ...args) => new Promise(resolve => socket.emit(event, ...args, resolve));
let status = null, agents = [], resets = 0;
socket.on('session-status', value => { status = value; });
socket.on('agents-status', value => { agents = value; });
socket.on('firehose-reset', () => { resets++; });

function registerWithToken(settings) {
    const name = settings.profile.name;
    const token = tokens.get(name) ?? `agent-token-${name}-${++tokenCounter}`;
    tokens.set(name, token);
    mindserver.registerAgent(settings, 3200 + tokenCounter, token);
    return token;
}
async function agentSocket(name) {
    const token = tokens.get(name) ?? registerWithToken(settingsFor(name));
    const s = connect(ORIGIN, { transports: ['websocket'], reconnection: false, auth: { agentToken: token } });
    await once(s, 'connect');
    return s;
}

after(async () => {
    socket.close();
    await mindserver.closeMindServer();
    rmSync(root, { recursive: true, force: true });
    if (savedToken === undefined) delete process.env.MINDCRAFT_CONTROL_TOKEN;
    else process.env.MINDCRAFT_CONTROL_TOKEN = savedToken;
    if (savedHost === undefined) delete process.env.MINDCRAFT_BIND_HOST;
    else process.env.MINDCRAFT_BIND_HOST = savedHost;
});

test('the MindServer saves agents, settings, folders, the world and the firehose', async t => {
    botFiles('dee', 'dee before');
    botFiles('eli', 'eli before');
    registerWithToken(settingsFor('dee'));
    registerWithToken(settingsFor('eli', { port: 25566 }));
    const dee = await agentSocket('dee');
    t.after(() => dee.close());
    dee.emit('connect-agent-process', 'dee');
    dee.emit('login-agent', 'dee');
    dee.emit('bot-output', 'dee', 'hello from dee');
    await sleep(60);

    assert.equal((await ask('save-session', { name: 'bad name' })).success, false);
    const saved = await ask('save-session', { name: 'run' });
    assert.equal(saved.success, true, saved.error);
    assert.equal(status.name, 'run');
    assert.equal(status.autosave, true);
    const session = sessions.readSession('run');
    assert.deepEqual(session.agents.map(agent => agent.name), ['dee', 'eli']);
    assert.equal(session.world.port, 25565);
    assert.equal(session.agents[1].settings.port, 25566);
    assert.match(read(path.join(saves, 'run/bots/dee/memory.json')), /dee before/);
    assert.match(read(path.join(saves, 'run/firehose.jsonl')), /hello from dee/);
    assert.equal(session.autosave, true);

    const list = await ask('get-sessions');
    assert.ok(list.sessions.some(s => s.name === 'run' && s.agents.length === 2));
    assert.equal(list.current.name, 'run');
    assert.deepEqual(agents.map(agent => agent.port), [25565, 25566]);
    assert.ok(agents.every(agent => typeof agent.viewerPort === 'number'));

    // autosave choice is kept with the session, and turning it off stops periodic saves
    assert.equal((await ask('set-autosave', false)).autosave, false);
    assert.equal(sessions.readSession('run').autosave, false);
    write(path.join(botDir('dee'), 'memory.json'), JSON.stringify({ memory: 'dee unsaved' }));
    await sleep(140);
    assert.match(read(path.join(saves, 'run/bots/dee/memory.json')), /dee before/);
    write(path.join(botDir('dee'), 'memory.json'), JSON.stringify({ memory: 'dee before' }));
});

test('saving over another session needs overwrite', async () => {
    sessions.saveSession({ name: 'other', agents: [], world: WORLD });
    const refused = await ask('save-session', { name: 'other' });
    assert.equal(refused.success, false);
    assert.equal(refused.exists, true);
    const forced = await ask('save-session', { name: 'other', overwrite: true, world: { ...WORLD, host: 'example.test' } });
    assert.equal(forced.success, true);
    assert.equal(sessions.readSession('other').world.host, 'example.test');
    assert.equal((await ask('save-session', { name: 'run', overwrite: true })).success, true);
    assert.equal(status.name, 'run');
});

test('loading restores folders, settings, firehose and starts agents from saved data', async t => {
    registerWithToken(settingsFor('fay'));
    const fay = await agentSocket('fay');
    t.after(() => fay.close());
    fay.emit('connect-agent-process', 'fay');
    fay.emit('bot-output', 'fay', 'said after the save');
    await sleep(50);
    write(path.join(botDir('dee'), 'memory.json'), JSON.stringify({ memory: 'dee after save' }));

    control.created.length = 0; control.destroyed.length = 0;
    const loaded = await ask('load-session', { name: 'run', copy: false, world: { port: 25570 } });
    assert.equal(loaded.success, true, loaded.error);
    assert.equal(loaded.name, 'run');
    assert.deepEqual(control.destroyed.sort(), ['dee', 'eli', 'fay']);
    assert.deepEqual(control.created.map(s => s.profile.name), ['dee', 'eli']);
    assert.ok(control.created.every(s => s.port === 25570 && s.host === '127.0.0.1'));
    assert.ok(control.created.every(s => s.options.load_memory === true && s.options.init_message === null));
    assert.ok(control.created.every(s => /loaded from a save/.test(s.options.note)));
    assert.equal(control.created[0].profile.model, 'test-model');
    assert.match(read(path.join(bots, 'dee/memory.json')), /dee before/);
    assert.deepEqual(agents.map(agent => agent.name), ['dee', 'eli']);
    assert.equal(status.name, 'run');
    assert.equal(status.busy, false);
    assert.ok(resets > 0);
    const page = await ask('get-firehose', {});
    assert.deepEqual(page.events.map(event => event.text), ['hello from dee']);
    assert.match((await ask('load-session', { name: 'nothing_here' })).error, /no session/);
});

test('loading as a copy, with wake and a note, leaves the source session as it was', async () => {
    const before = read(path.join(saves, 'run/session.json'));
    control.created.length = 0;
    const loaded = await ask('load-session', {
        name: 'run', copy: true, wake: true, note: '  watch the north gate  ',
    });
    assert.equal(loaded.success, true, loaded.error);
    assert.equal(loaded.name, 'run_2');
    assert.equal(status.name, 'run_2');
    assert.ok(control.created.every(s => s.options.init_message === 'Your session was loaded from a save. Carry on from where you left off.'));
    assert.ok(control.created.every(s => /Note from the user: watch the north gate/.test(s.options.note)));

    write(path.join(botDir('dee'), 'memory.json'), JSON.stringify({ memory: 'dee in the copy' }));
    assert.equal((await ask('save-session', { name: 'run_2' })).success, true);
    assert.match(read(path.join(saves, 'run_2/bots/dee/memory.json')), /in the copy/);
    assert.match(read(path.join(saves, 'run/bots/dee/memory.json')), /dee before/);
    assert.equal(read(path.join(saves, 'run/session.json')), before);
});

test('a saved session\'s firehose is read without loading it, with filtering and paging', async () => {
    const log = await ask('get-saved-firehose', 'run', {});
    assert.ok(log.events.some(event => event.from === 'dee' && event.text === 'hello from dee'));
    assert.deepEqual(log.senders, ['dee']);
    assert.equal((await ask('get-saved-firehose', 'run', { text: 'no such words' })).events.length, 0);
    assert.equal((await ask('get-saved-firehose', 'run', { from: ['dee'], text: 'HELLO' })).events.length, 1);
    assert.match((await ask('get-saved-firehose', 'never_saved', {})).error, /no session/);
    assert.match((await ask('get-saved-firehose', '../bots', {})).error, /name/);
});

test('stopped agents save as stopped and load without starting a process', async () => {
    registerWithToken(settingsFor('stopped', { init_message: 'hello' }));
    socket.emit('stop-agent', 'stopped');
    await sleep(30);
    assert.equal((await ask('save-session', { name: 'stopped-session' })).success, true);
    const saved = sessions.readSession('stopped-session');
    assert.equal(saved.agents.find(agent => agent.name === 'stopped').connected, false);
    assert.equal(saved.agents.find(agent => agent.name === 'dee').connected, true);
});

test('bot histories are read a page at a time from working folders or a save', async () => {
    const turn = (i, time) => ({ role: i % 2 ? 'assistant' : 'user', content: 'turn ' + i, ...(time ? { time } : {}) });
    write(path.join(botDir('dee'), 'histories/one.json'), '[]');
    write(path.join(botDir('dee'), 'histories/12-1-2026_6-11-50PM.json'), JSON.stringify([turn(0), turn(1), turn(2)]));
    const early = new Date(Date.now() - 60000);
    utimesSync(path.join(botDir('dee'), 'histories/12-1-2026_6-11-50PM.json'), early, early);
    write(path.join(botDir('dee'), 'histories/12-1-2026_7-00-00PM.json'), JSON.stringify([turn(3, 1000), turn(4, 2000)]));
    write(path.join(botDir('dee'), 'memory.json'), JSON.stringify({ memory: 'dee', turns: [turn(5, 3000), turn(6, 4000)] }));

    const all = await ask('get-bot-history', '', { bot: 'dee' });
    assert.equal(all.error, undefined, all.error);
    assert.equal(all.bots.find(bot => bot.name === 'dee').total, 7);
    assert.deepEqual(all.turns.map(t => t.content), [0, 1, 2, 3, 4, 5, 6].map(i => 'turn ' + i));
    assert.deepEqual(all.turns.map(t => t.live), [false, false, false, false, false, true, true]);
    assert.deepEqual(all.turns.map(t => t.time), [null, null, null, 1000, 2000, 3000, 4000]);
    assert.equal(new Date(all.turns[0].opens).getHours(), 18);
    assert.ok(all.turns[3].opens > all.turns[0].opens && all.turns[1].opens === undefined);
    assert.equal(all.next, 0);

    const last = await ask('get-bot-history', '', { bot: 'dee', limit: 3 });
    assert.deepEqual(last.turns.map(t => t.n), [4, 5, 6]);
    assert.equal(last.next, 4);
    const earlier = await ask('get-bot-history', '', { bot: 'dee', limit: 3, before: last.next });
    assert.deepEqual(earlier.turns.map(t => t.n), [1, 2, 3]);
    assert.equal((await ask('get-bot-history', '', { bot: '../../etc' })).bot, all.bots[0].name);

    // a saved session is read as saved, without loading it
    assert.equal((await ask('save-session', { name: 'told', overwrite: true })).success, true);
    assert.equal((await ask('set-autosave', false)).autosave, false);
    write(path.join(botDir('dee'), 'memory.json'), JSON.stringify({ memory: 'dee', turns: [turn(5, 3000), turn(6, 4000), turn(7, 5000)] }));
    assert.equal((await ask('end-session', { save: false })).success, true);
    assert.equal((await ask('get-bot-history', 'told', { bot: 'dee' })).total, 7);
    assert.equal((await ask('get-bot-history', '', { bot: 'dee' })).total, 8);
    assert.match((await ask('get-bot-history', 'never_saved', {})).error, /no session/);
    assert.match((await ask('get-bot-history', '../bots', {})).error, /name/);
    assert.notEqual(JSON.parse(read(path.join(saves, 'told/conversations.json'))), null);
});

test('ending a session removes agents and resets the firehose when asked, and autosave follows the session', async () => {
    registerWithToken(settingsFor('one'));
    assert.equal((await ask('save-session', { name: 'ending', overwrite: true })).success, true);
    assert.equal(status.autosave, true);
    assert.equal((await ask('set-autosave', false)).autosave, false);
    assert.equal(sessions.readSession('ending').autosave, false);
    write(path.join(botDir('one'), 'memory.json'), JSON.stringify({ memory: 'never saved' }));
    const currentNames = agents.map(agent => agent.name).sort();
    control.destroyed.length = 0; resets = 0;
    const ended = await ask('end-session', { save: false, remove: true });
    assert.equal(ended.success, true, ended.error);
    assert.equal(ended.removed, true);
    assert.deepEqual(control.destroyed.sort(), currentNames);
    assert.deepEqual(agents, []);
    assert.equal(status.name, null);
    assert.ok(resets > 0);
    assert.equal((await ask('get-firehose', {})).total, 0);
    // the removed agents' folders are set aside, so a new agent of the same name starts with nothing of theirs
    assert.equal(existsSync(botDir('one')), false);
    const aside = readdirSync(bots).filter(name => /^one\.removed-\d+$/.test(name));
    assert.equal(aside.length, 1);
    assert.match(read(path.join(bots, aside[0], 'memory.json')), /never saved/);
    assert.ok(ended.set_aside.includes(aside[0]));
    assert.equal((await ask('end-session', {})).success, false);

    // loading keeps the saved autosave choice and stopped state
    const loaded = await ask('load-session', { name: 'ending' });
    assert.equal(loaded.success, true, loaded.error);
    assert.equal(status.autosave, false);
    assert.equal(sessions.readSession('ending').agents.find(agent => agent.name === 'stopped').connected, false);
    assert.equal((await ask('set-autosave', true)).autosave, true);
    assert.equal(sessions.readSession('ending').autosave, true);
});

test('settings applied to a stopped agent are kept and can start it', async () => {
    registerWithToken(settingsFor('hal'));
    const process = {
        initial_options: { load_memory: true, init_message: 'Old.', note: 'session note' },
        setInitialOptions(options) { this.initial_options = options; },
    };
    control.processes.set('hal', process);
    try {
        const edited = { ...settingsFor('hal'), init_message: 'Changed.' };
        socket.emit('set-agent-settings', 'hal', edited, { start: false });
        await sleep(30);
        const kept = await ask('get-settings', 'hal');
        assert.equal(kept.settings.init_message, 'Changed.');
        assert.equal(process.initial_options.init_message, 'Changed.');
        assert.equal(process.initial_options.load_memory, true, JSON.stringify({ opts: process.initial_options, keptLoad: kept.settings.load_memory }));
        assert.equal(process.initial_options.note, 'session note');
        socket.emit('set-agent-settings', 'hal', { ...edited, init_message: 'Again.' }, { start: true });
        await sleep(30);
        assert.equal((await ask('get-settings', 'hal')).settings.init_message, 'Again.');
    } finally {
        control.processes.delete('hal');
    }
});

test('a stopped agent loaded from a session keeps its memory when its settings are edited on the page', async () => {
    botFiles('sleepy', 'sleepy remembers');
    sessions.saveSession({
        name: 'sleepy_session',
        agents: [{ name: 'sleepy', settings: settingsFor('sleepy', { load_memory: false }), connected: false }],
        world: WORLD,
    });
    control.created.length = 0;
    const loaded = await ask('load-session', { name: 'sleepy_session' });
    assert.equal(loaded.success, true, loaded.error);
    const created = control.created.find(entry => entry.profile.name === 'sleepy');
    assert.equal(created.options.load_memory, true);
    const process = {
        initial_options: { load_memory: created.options.load_memory, init_message: null, note: created.options.note },
        setInitialOptions(options) { this.initial_options = options; },
    };
    control.processes.set('sleepy', process);
    try {
        // as the page does: the settings it was given, with one field changed, sent back whole
        const settings = (await ask('get-settings', 'sleepy')).settings;
        settings.profile.model = 'another-model';
        assert.equal((await ask('set-agent-settings', 'sleepy', settings, { start: false })).success, true);
        assert.equal(process.initial_options.load_memory, true);
    } finally {
        control.processes.delete('sleepy');
    }
});

test('the session status is settled before a load or an end is answered', async () => {
    // the order the messages arrive in, noted as each one is handled: an answer is noted in its callback, not
    // after an await, which can run later than a message that came in after it
    const seen = [];
    const onStatus = value => seen.push(['status', value.busy]);
    const answered = (event, options) => new Promise(resolve => socket.emit(event, options, (res) => {
        seen.push(['answer', res.success]);
        resolve(res);
    }));
    socket.on('session-status', onStatus);
    try {
        const loaded = await answered('load-session', { name: 'run' });
        assert.equal(loaded.success, true, loaded.error);
        const ended = await answered('end-session', { save: false });
        assert.equal(ended.success, true, ended.error);
    } finally {
        socket.off('session-status', onStatus);
    }
    // what a page that acts on an answer has been told: the last status before each answer is not busy
    for (let i = 0; i < seen.length; i++) {
        if (seen[i][0] !== 'answer') continue;
        const last = seen.slice(0, i).findLast(entry => entry[0] === 'status');
        assert.equal(last?.[1], false, JSON.stringify(seen));
    }
});

test('a load sets aside the folders of the running agents it ends that are not in the session', async () => {
    registerWithToken(settingsFor('jill'));
    botFiles('jill', 'jill before the load');
    write(path.join(botDir('kim'), 'memory.json'), JSON.stringify({ memory: 'kim, not running' }));
    const loaded = await ask('load-session', { name: 'run' });
    assert.equal(loaded.success, true, loaded.error);
    assert.ok(!sessions.readSession('run').agents.some(agent => agent.name === 'jill'));
    // jill's memory can't come back to a new agent of the same name: her folder is set aside, as an end with
    // remove does
    assert.equal(existsSync(botDir('jill')), false);
    const aside = readdirSync(bots).filter(name => /^jill\.removed-\d+$/.test(name));
    assert.equal(aside.length, 1);
    assert.match(read(path.join(bots, aside[0], 'memory.json')), /jill before the load/);
    assert.ok(loaded.set_aside.includes(aside[0]));
    // a folder whose agent wasn't running is not the load's to touch
    assert.match(read(path.join(botDir('kim'), 'memory.json')), /kim, not running/);
});
