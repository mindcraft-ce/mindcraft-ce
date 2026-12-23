// Session edge cases from the PR review: pending agent operations block saves, failed restores roll back,
// world fields cannot overwrite profiles, rollback keeps history order, and an empty session still autosaves.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { io as connect } from 'socket.io-client';
import * as sessions from '../src/mindcraft/sessions.js';
import * as mindserver from '../src/mindcraft/mindserver.js';
import { historyPage } from '../src/mindcraft/bot_history.js';

for (const method of ['log', 'warn', 'error']) console[method] = () => {};
const savedToken = process.env.MINDCRAFT_CONTROL_TOKEN;
const savedHost = process.env.MINDCRAFT_BIND_HOST;
delete process.env.MINDCRAFT_CONTROL_TOKEN;
delete process.env.MINDCRAFT_BIND_HOST;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Waits for what an autosave brings about, however long a busy machine takes to get to it. The check that follows
// says what is wrong when it never comes.
async function until(done, ms = 10000) {
    for (const end = Date.now() + ms; !done() && Date.now() < end;) await sleep(10);
}
const root = mkdtempSync(path.join(tmpdir(), 'ce-mindserver-review-'));
const bots = path.join(root, 'bots');
const saves = path.join(root, 'sessions');
sessions.setDirs({ bots, sessions: saves });
const write = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
const read = file => readFileSync(file, 'utf8');
const WORLD = { host: '127.0.0.1', port: 25565, minecraft_version: 'auto', auth: 'offline' };
const settingsFor = (name, more = {}) => ({
    ...WORLD, base_profile: 'survival', init_message: 'Say hello.',
    profile: { name, model: 'test-model' }, ...more,
});
function botFiles(name, memory = 'first') {
    write(path.join(bots, name, 'memory.json'), JSON.stringify({ memory }));
    write(path.join(bots, name, 'output.log'), 'started\n');
}

let tokenCounter = 0;
const tokens = new Map();
const state = { created: [], destroyed: [], failName: null, delay: null };
const control = {
    getAgentProcess() { return undefined; },
    startAgent() {},
    stopAgent() {},
    setRestartMessage() {},
    async createAgent(settings, options = {}) {
        const name = settings.profile.name;
        if (state.delay?.name === name) {
            state.delay.entered();
            await state.delay.gate;
        }
        if (state.failName === name) return { success: false, error: 'cannot start agent' };
        state.created.push({ name, settings: JSON.parse(JSON.stringify(settings)), options });
        const token = tokens.get(name) ?? `review-token-${name}-${++tokenCounter}`;
        tokens.set(name, token);
        mindserver.registerAgent(settings, 3400 + tokenCounter, token);
        return { success: true, error: null };
    },
    async destroyAgentAndWait(name) { state.destroyed.push(name); },
};

const server = mindserver.createMindServer(false, 0, {
    bots_dir: bots, sessions_dir: saves, agent_control: control, autosave_ms: 20,
});
await once(server, 'listening');
const socket = connect(`http://127.0.0.1:${server.address().port}`, { transports: ['websocket'], reconnection: false });
await once(socket, 'connect');
const ask = (event, ...args) => new Promise(resolve => socket.emit(event, ...args, resolve));
let status = null;
socket.on('session-status', value => { status = value; });

after(async () => {
    socket.close();
    await mindserver.closeMindServer();
    rmSync(root, { recursive: true, force: true });
    if (savedToken === undefined) delete process.env.MINDCRAFT_CONTROL_TOKEN;
    else process.env.MINDCRAFT_CONTROL_TOKEN = savedToken;
    if (savedHost === undefined) delete process.env.MINDCRAFT_BIND_HOST;
    else process.env.MINDCRAFT_BIND_HOST = savedHost;
});

test('saves, set-autosave and the autosave timer are refused or skipped during an agent operation', async () => {
    botFiles('steady', 'steady working');
    assert.equal((await ask('create-agent', settingsFor('steady'))).success, true);
    assert.equal((await ask('save-session', { name: 'steady_session' })).success, true);

    const gate = Promise.withResolvers();
    const entered = Promise.withResolvers();
    state.delay = { name: 'slow', entered: entered.resolve, gate: gate.promise };
    const creating = ask('create-agent', settingsFor('slow'));
    await entered.promise;
    try {
        const refused = await ask('save-session', { name: 'steady_session' });
        assert.equal(refused.success, false);
        assert.match(refused.error, /operation is in progress/i);
        const auto = await ask('set-autosave', false);
        assert.match(auto.error, /operation is in progress/i);
        await sleep(80);
        assert.deepEqual(sessions.readSession('steady_session').agents.map(agent => agent.name), ['steady']);
        state.failName = 'slow';
    } finally {
        gate.resolve();
    }
    const result = await creating;
    state.delay = null;
    state.failName = null;
    assert.equal(result.success, false);
    await sleep(60);
    assert.deepEqual(sessions.readSession('steady_session').agents.map(agent => agent.name), ['steady']);
    assert.equal(existsSync(path.join(bots, 'slow')), false);
});

test('a load whose agent creation returns success false rolls back and keeps saved and live data', async () => {
    // Give the live agent history files with distinct timestamps so rollback ordering can be checked too.
    const older = new Date(Date.now() - 120000), newer = new Date(Date.now() - 60000);
    write(path.join(bots, 'steady', 'histories', 'older.json'), JSON.stringify([{ role: 'user', content: 'older turn' }]));
    write(path.join(bots, 'steady', 'histories', 'newer.json'), JSON.stringify([{ role: 'user', content: 'newer turn' }]));
    utimesSync(path.join(bots, 'steady', 'histories', 'older.json'), older, older);
    utimesSync(path.join(bots, 'steady', 'histories', 'newer.json'), newer, newer);
    write(path.join(bots, 'steady', 'memory.json'), JSON.stringify({ memory: 'steady before failed load' }));

    botFiles('bad', 'bad saved data');
    sessions.saveSession({
        name: 'broken_load',
        agents: [
            { name: 'steady', settings: settingsFor('steady'), connected: true },
            { name: 'bad', settings: settingsFor('bad'), connected: true },
        ],
        world: WORLD,
    });
    rmSync(path.join(bots, 'bad'), { recursive: true, force: true });
    state.failName = 'bad';
    let failed;
    try {
        failed = await ask('load-session', { name: 'broken_load' });
    } finally {
        state.failName = null;
    }
    assert.equal(failed.success, false);
    assert.match(failed.error, /Could not restore agents/);
    assert.equal(status.name, 'steady_session');
    assert.equal((await ask('get-settings', 'steady')).settings.profile.name, 'steady');
    assert.match(read(path.join(bots, 'steady', 'memory.json')), /steady before failed load/);
    assert.match(read(path.join(saves, 'broken_load', 'bots', 'bad', 'memory.json')), /bad saved data/);
    assert.deepEqual(sessions.readSession('broken_load').agents.map(agent => agent.name), ['steady', 'bad']);
    assert.deepEqual(historyPage(path.join(bots, 'steady'), { limit: 10 }).turns.map(turn => turn.content),
        ['older turn', 'newer turn']);
});

test('a failed load of a copy removes the copy it made', async () => {
    assert.equal(existsSync(path.join(saves, 'broken_load_2')), false);
    state.failName = 'bad';
    let failed;
    try {
        failed = await ask('load-session', { name: 'broken_load', copy: true });
    } finally {
        state.failName = null;
    }
    assert.equal(failed.success, false);
    assert.equal(existsSync(path.join(saves, 'broken_load_2')), false);
    assert.equal(existsSync(path.join(saves, 'broken_load', 'session.json')), true);
    assert.equal(status.name, 'steady_session');
});

test('saved world fields are restricted and cannot replace every agent profile', async () => {
    botFiles('good', 'good data');
    botFiles('bad', 'bad data');
    sessions.saveSession({
        name: 'world_fields',
        agents: [
            { name: 'good', settings: settingsFor('good'), connected: true },
            { name: 'bad', settings: settingsFor('bad'), connected: true },
        ],
        world: WORLD,
    });
    const file = path.join(saves, 'world_fields', 'session.json');
    const data = JSON.parse(read(file, 'utf8'));
    data.world = { ...WORLD, profile: { name: 'good', model: 'hijacked', modes: {} }, extra: 'ignored' };
    write(file, JSON.stringify(data));

    state.created.length = 0;
    const loaded = await ask('load-session', { name: 'world_fields' });
    assert.equal(loaded.success, true, loaded.error);
    assert.deepEqual(state.created.map(entry => entry.name), ['good', 'bad']);
    const createdBad = state.created.find(entry => entry.name === 'bad').settings;
    assert.equal(createdBad.profile.name, 'bad');
    assert.equal(createdBad.profile.model, 'test-model');
    assert.equal((await ask('save-session', { name: 'world_fields', overwrite: true })).success, true);
    assert.equal(sessions.readSession('world_fields').world.profile, undefined);
    assert.equal(sessions.readSession('world_fields').world.extra, undefined);

    const withExtra = await ask('save-session', { name: 'saved_world_fields', world: { ...WORLD, profile: { name: 'hijack' } } });
    assert.equal(withExtra.success, true, withExtra.error);
    assert.equal(sessions.readSession('saved_world_fields').world.profile, undefined);
});

test('a save keeps only world values of the right type, and none that are empty', async () => {
    botFiles('typed', 'typed data');
    assert.equal((await ask('end-session', { save: false, remove: true })).success, true);
    assert.equal((await ask('create-agent', settingsFor('typed'))).success, true);
    const saved = await ask('save-session', {
        name: 'typed_world', world: { host: '', port: { at: 1 }, minecraft_version: true, auth: 'nonsense' },
    });
    assert.equal(saved.success, true, saved.error);
    // what was sent is dropped, and the agent's own world is kept in its place
    assert.deepEqual(sessions.readSession('typed_world').world, WORLD);
    assert.equal((await ask('load-session', { name: 'typed_world' })).success, true);

    // a save written before these checks, or by hand, still loads: its bad values are not used
    const file = path.join(saves, 'typed_world', 'session.json');
    write(file, JSON.stringify({ ...JSON.parse(read(file)), world: { host: false, port: '', auth: { x: 1 } } }));
    state.created.length = 0;
    const loaded = await ask('load-session', { name: 'typed_world', world: { port: 'not a number', host: '' } });
    assert.equal(loaded.success, true, loaded.error);
    assert.deepEqual(state.created.map(entry => [entry.settings.host, entry.settings.port, entry.settings.auth]),
        [['127.0.0.1', 25565, 'offline']]);
});

test('every save works the world out from the agents, so a later settings edit is kept', async () => {
    const edited = settingsFor('typed', { port: 25599 });
    assert.equal((await ask('set-agent-settings', 'typed', edited, {})).success, true);
    await until(() => sessions.readSession('typed_world').world.port === 25599); // an autosave
    assert.equal(sessions.readSession('typed_world').world.port, 25599);
    // and a load without a world of its own starts each agent where its settings say
    state.created.length = 0;
    assert.equal((await ask('load-session', { name: 'typed_world' })).success, true);
    assert.deepEqual(state.created.map(entry => entry.settings.port), [25599]);
});

test('destroying the last agent is persisted by autosave instead of resurrecting it on load', async () => {
    assert.equal((await ask('end-session', { save: false, remove: true })).success, true);
    botFiles('solo', 'solo memory');
    assert.equal((await ask('create-agent', settingsFor('solo'))).success, true);
    assert.equal((await ask('save-session', { name: 'solo_session' })).success, true);
    assert.equal((await ask('destroy-agent', 'solo')).success, true);
    await until(() => sessions.readSession('solo_session').agents.length === 0
        && !existsSync(path.join(saves, 'solo_session', 'bots', 'solo')));
    const saved = sessions.readSession('solo_session');
    assert.deepEqual(saved.agents, []);
    assert.equal(existsSync(path.join(saves, 'solo_session', 'bots', 'solo')), false);
    assert.equal(status.name, 'solo_session');
});

test('an autosave that fails says so in the session status, until one succeeds', { skip: process.platform === 'win32' }, async () => {
    assert.equal((await ask('end-session', { save: false, remove: true })).success, true);
    botFiles('failing', 'failing data');
    assert.equal((await ask('create-agent', settingsFor('failing'))).success, true);
    assert.equal((await ask('save-session', { name: 'failing_session' })).success, true);
    assert.equal(status.autosave_error, null);
    // saves refuse symbolic links, so every autosave fails while this is here
    const link = path.join(bots, 'failing', 'outside');
    symlinkSync(root, link);
    try {
        await until(() => status.autosave_error);
        assert.equal(status.autosave, true);
        assert.match(status.autosave_error ?? '', /symbolic link/);
    } finally {
        rmSync(link);
    }
    await until(() => status.autosave_error === null);
    assert.equal(status.autosave_error, null);
});
