import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, mkdtempSync, rmSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { io as connect } from 'socket.io-client';
import * as sessions from '../src/mindcraft/sessions.js';
import * as mindserver from '../src/mindcraft/mindserver.js';

for (const method of ['log', 'warn', 'error']) console[method] = () => {};
const TOKEN = 'hardening-control-token';
const savedToken = process.env.MINDCRAFT_CONTROL_TOKEN;
const savedHost = process.env.MINDCRAFT_BIND_HOST;
process.env.MINDCRAFT_CONTROL_TOKEN = TOKEN;
delete process.env.MINDCRAFT_BIND_HOST;

const root = mkdtempSync(path.join(tmpdir(), 'ce-mindserver-hardening-'));
const bots = path.join(root, 'bots');
const saves = path.join(root, 'sessions');
const write = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
const read = file => readFileSync(file, 'utf8');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Waits for what comes over a socket, which takes its time on a busy computer. What never comes fails the check after it. */
async function until(done, ms = 5000) {
    for (const end = Date.now() + ms; !done() && Date.now() < end;) await sleep(5);
}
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
const state = {
    created: [],
    destroyed: [],
    destroyHook: null,
    restoreFailure: null,
    failCreateName: null,
};
const control = {
    getAgentProcess() { return undefined; },
    startAgent() {},
    stopAgent() {},
    setRestartMessage() {},
    async createAgent(settings, options = {}) {
        const name = settings.profile.name;
        if (state.failCreateName === name) throw new Error('create exploded');
        state.created.push({ name, options, settings: JSON.parse(JSON.stringify(settings)) });
        const token = tokens.get(name) ?? `hardening-token-${name}-${++tokenCounter}`;
        tokens.set(name, token);
        mindserver.registerAgent(settings, 3300 + tokenCounter, token);
        return { success: true, error: null };
    },
    async destroyAgentAndWait(name) {
        if (state.destroyHook) await state.destroyHook(name);
        state.destroyed.push(name);
    },
};
let restoreImpl = name => {
    if (state.restoreFailure) throw new Error(state.restoreFailure);
    return sessions.restoreSession(name);
};

const server = mindserver.createMindServer(false, 0, {
    bots_dir: bots,
    sessions_dir: saves,
    agent_control: control,
    restoreSession: name => restoreImpl(name),
    autosave_ms: 40,
});
await once(server, 'listening');
const PORT = server.address().port;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const controlSocket = connect(ORIGIN, { transports: ['websocket'], reconnection: false, auth: { controlToken: TOKEN } });
await once(controlSocket, 'connect');
const ask = (event, ...args) => new Promise(resolve => controlSocket.emit(event, ...args, resolve));
let status = null;
controlSocket.on('session-status', value => { status = value; });

after(async () => {
    controlSocket.close();
    await mindserver.closeMindServer();
    rmSync(root, { recursive: true, force: true });
    if (savedToken === undefined) delete process.env.MINDCRAFT_CONTROL_TOKEN;
    else process.env.MINDCRAFT_CONTROL_TOKEN = savedToken;
    if (savedHost === undefined) delete process.env.MINDCRAFT_BIND_HOST;
    else process.env.MINDCRAFT_BIND_HOST = savedHost;
});

test('protected HTML routes reject encoded and double-slash bypasses; item assets are gated and traversal-safe', async () => {
    mindserver.registerAgent(settingsFor('AssetBot'), 3301, 'asset-token');
    for (const route of ['/history%2Ehtml', '/firehose%2Ehtml', '/%68istory.html', '/./history.html',
        '/%2e/history.html', '//history.html', '//firehose.html',
        '/.%5chistory.html', '/%2e%5chistory.html', '/history.html.', '/history.html%20', '/history.html::$DATA']) {
        const res = await fetch(ORIGIN + route, { redirect: 'manual' });
        assert.equal(res.status, 401, `${route} without auth must be refused`);
    }
    const login = await fetch(`${ORIGIN}/?token=${TOKEN}`, { redirect: 'manual' });
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    assert.match(cookie, /mindcraft_control=/);
    for (const route of ['/history%2Ehtml', '/firehose%2Ehtml']) {
        const res = await fetch(ORIGIN + route, { headers: { Cookie: cookie } });
        assert.equal(res.status, 200, `${route} authorized`);
    }

    assert.equal((await fetch(`${ORIGIN}/assets/item/AssetBot/stone.png`)).status, 401);
    for (const route of [
        '/assets/item/AssetBot/..%2F..%2Fsecret.png',
        '/assets/item/AssetBot/%2e%2e%2f%2e%2e%2fsecret.png',
        '/assets/item/AssetBot/__proto__.png',
        '/assets/item/__proto__/stone.png',
        '/assets/item/AssetBot/..%5C..%5Csecret.png',
        '/assets/item/constructor/stone.png',
    ]) {
        const res = await fetch(ORIGIN + route, { headers: { Cookie: cookie } });
        assert.equal(res.status, 400, `${route} must be rejected`);
    }
    const valid = await fetch(`${ORIGIN}/assets/item/AssetBot/stone.png`, { headers: { Cookie: cookie } });
    assert.ok([200, 404].includes(valid.status), `valid item route should work: ${valid.status}`);
});

test('create-agent, registerAgent and socket payloads reject traversal, prototype keys and malformed data', async () => {
    for (const name of ['../../tmp/escaped', '__proto__', 'constructor', 'prototype', 'a/b', 'bad name']) {
        const result = await ask('create-agent', { ...settingsFor(name), profile: { name } });
        assert.equal(result.success, false, name);
        assert.match(result.error, /Invalid agent name/, name);
    }
    const missing = await ask('create-agent', { host: '127.0.0.1', port: 25565, profile: {} });
    assert.equal(missing.success, false);
    assert.match(missing.error, /required/i);
    assert.throws(() => mindserver.registerAgent({ profile: { name: '../escape' } }, 1, 'token'), /Invalid agent name/);
    assert.equal(state.created.some(c => ['../../tmp/escaped', '__proto__', 'constructor'].includes(c.name)), false);

    // a valid agent to send payloads at
    await control.createAgent(settingsFor('PayloadBot'));
    for (const name of ['__proto__', 'constructor', 'nobody_here']) {
        const view = await ask('set-view', name, true);
        assert.ok(view.error, `set-view ${name}`);
        const destroy = await ask('destroy-agent', name);
        assert.ok(destroy.error, `destroy-agent ${name}`);
    }
    for (const bad of [null, 'not an object', [], 42, {}, { profile: {} },
        { ...settingsFor('Other'), profile: { name: 'Other', model: 'test-model' } }]) {
        const result = await ask('set-agent-settings', 'PayloadBot', bad);
        assert.ok(result.error, `set-agent-settings ${JSON.stringify(bad)}`);
    }
    assert.equal(Object.hasOwn(Object.prototype, 'view_on'), false);
    assert.equal(Object.hasOwn(Object.prototype, 'stopped'), false);
    assert.equal((await ask('get-settings', 'PayloadBot')).settings.profile.name, 'PayloadBot');
});

test('agent mutations are refused while a session is busy, and destroy waits before allowing the same name again', async () => {
    mindserver.registerAgent(settingsFor('BusyBot'), 3302, 'busy-token');
    sessions.saveSession({
        name: 'busy_session',
        agents: [{ name: 'loader', settings: settingsFor('loader'), connected: true }],
        world: WORLD,
    });
    let release;
    let entered;
    const gate = new Promise(resolve => { release = resolve; });
    const enteredPromise = new Promise(resolve => { entered = resolve; });
    state.destroyHook = async () => { entered(); await gate; };
    const loading = ask('load-session', { name: 'busy_session' });
    await enteredPromise;
    try {
        assert.match((await ask('create-agent', settingsFor('newbie'))).error, /saved or loaded/);
        assert.ok((await ask('set-agent-settings', 'BusyBot', settingsFor('BusyBot'))).error);
        assert.ok((await ask('set-view', 'BusyBot', true)).error);
        assert.ok((await ask('stop-agent', 'BusyBot')).error);
        assert.ok((await ask('start-agent', 'BusyBot')).error);
        assert.ok((await ask('destroy-agent', 'BusyBot')).error);
        assert.ok((await ask('set-autosave', false)).error);
        assert.equal(state.destroyed.includes('BusyBot'), false);
        assert.equal((await ask('get-settings', 'BusyBot')).settings.profile.name, 'BusyBot');
    } finally {
        state.destroyHook = null;
        release();
    }
    const loaded = await loading;
    assert.equal(loaded.success, true, loaded.error);
    assert.equal(status.busy, false);

    // destroy keeps the connection until the process has actually stopped, preventing same-name races
    await control.createAgent(settingsFor('RaceBot'));
    let releaseDestroy;
    const destroyGate = new Promise(resolve => { releaseDestroy = resolve; });
    state.destroyHook = async name => { if (name === 'RaceBot') await destroyGate; };
    const destroying = ask('destroy-agent', 'RaceBot');
    await sleep(10);
    const raced = await ask('create-agent', settingsFor('RaceBot'));
    assert.equal(raced.success, false);
    assert.match(raced.error, /already exists/i);
    state.destroyHook = null;
    releaseDestroy();
    assert.equal((await destroying).success, true);
    const recreated = await ask('create-agent', settingsFor('RaceBot'));
    assert.equal(recreated.success, true, recreated.error);
});

test('session load validates first, keeps live agents and autosave intact, and rolls back on restore failure', async () => {
    botFiles('keeper', 'keeper memory');
    await control.createAgent(settingsFor('keeper'));
    state.created.length = 0;
    state.destroyed.length = 0;
    assert.equal((await ask('save-session', { name: 'live' })).success, true);
    assert.equal(status.name, 'live');
    assert.equal(status.autosave, true);

    // malformed session JSON
    write(path.join(saves, 'malformed', 'session.json'), '{not json');
    assert.equal((await ask('load-session', { name: 'malformed' })).success, false);
    // invalid agent name in session
    write(path.join(saves, 'badname', 'session.json'), JSON.stringify({
        name: 'badname', saved: Date.now(), world: WORLD,
        agents: [{ name: '../../tmp/escaped', settings: { profile: { name: '../../tmp/escaped' } }, connected: true }],
    }));
    const badName = await ask('load-session', { name: 'badname' });
    assert.equal(badName.success, false);
    assert.match(badName.error, /invalid agent name/i);
    assert.equal(state.destroyed.length, 0, 'nothing was stopped for a rejected session');
    assert.equal((await ask('get-settings', 'keeper')).settings.profile.name, 'keeper');
    assert.equal(status.name, 'live');
    assert.equal(status.autosave, true);

    // the old autosave timer is still alive and saves the live session
    write(path.join(bots, 'keeper', 'memory.json'), JSON.stringify({ memory: 'autosaved after failures' }));
    await sleep(140);
    assert.match(read(path.join(saves, 'live', 'bots', 'keeper', 'memory.json')), /autosaved after failures/);
    assert.equal(existsSync(path.join(saves, 'live', 'bots', 'keeper', 'memory.json')), true);

    // a restore failure rolls back session state, timer and previous agents
    write(path.join(bots, 'keeper', 'memory.json'), JSON.stringify({ memory: 'working before restore failure' }));
    sessions.saveSession({
        name: 'throw_restore',
        agents: [{ name: 'keeper', settings: settingsFor('keeper'), connected: true }],
        world: WORLD,
    });
    write(path.join(saves, 'throw_restore', 'bots', 'keeper', 'memory.json'), JSON.stringify({ memory: 'from throw session' }));
    state.created.length = 0;
    state.destroyed.length = 0;
    state.restoreFailure = 'restore exploded';
    let failed;
    try {
        failed = await ask('load-session', { name: 'throw_restore' });
    } finally {
        state.restoreFailure = null;
    }
    assert.equal(failed.success, false);
    assert.match(failed.error, /restore exploded/);
    assert.ok(state.destroyed.includes('keeper'));
    assert.ok(state.created.some(c => c.name === 'keeper'), 'previous agent restarted');
    assert.equal(status.name, 'live');
    assert.equal(status.autosave, true);
    assert.equal(status.busy, false);
    assert.match(read(path.join(bots, 'keeper', 'memory.json')), /working before restore failure/);
    assert.equal(existsSync(path.join(saves, 'live', 'bots', 'keeper', 'memory.json')), true);
    assert.equal((await ask('get-settings', 'keeper')).settings.profile.name, 'keeper');
});

test('loading a stopped session preserves its note/load_memory options without a prompt', async () => {
    sessions.saveSession({
        name: 'stopped_opts_session',
        agents: [{ name: 'sleeper', settings: settingsFor('sleeper', { init_message: '' }), connected: false }],
        world: WORLD,
    });
    state.created.length = 0;
    const loaded = await ask('load-session', { name: 'stopped_opts_session', note: 'remember this' });
    assert.equal(loaded.success, true, loaded.error);
    const created = state.created.find(c => c.name === 'sleeper');
    assert.ok(created);
    assert.equal(created.options.start, false);
    assert.equal(created.options.load_memory, true);
    assert.equal(created.options.init_message, null);
    assert.match(created.options.note, /remember this/);
});

test('viewer-status from an agent is reflected in agents-status and is refused from an unauthenticated socket', async () => {
    const agentSettings = settingsFor('ViewBot', { render_bot_view: true });
    const token = await (async () => {
        await control.createAgent(agentSettings);
        return tokens.get('ViewBot');
    })();
    const agent = connect(ORIGIN, { transports: ['websocket'], reconnection: false, auth: { agentToken: token } });
    await once(agent, 'connect');
    agent.emit('connect-agent-process', 'ViewBot');
    agent.emit('login-agent', 'ViewBot');
    await sleep(20);
    let agents = [];
    let statusUpdates = 0;
    controlSocket.on('agents-status', value => { agents = value; statusUpdates++; });
    agent.emit('viewer-status', { available: false, error: 'prismarine-viewer is not installed' });
    const viewBot = () => agents.find(a => a.name === 'ViewBot');
    await until(() => viewBot()?.viewer_available === false);
    assert.equal(viewBot()?.viewer_available, false);
    assert.match(viewBot().viewer_error, /not installed/);
    agent.close();
    await until(() => !viewBot().socket_connected); // its leaving is an update too

    const anon = connect(ORIGIN, { transports: ['websocket'], reconnection: false });
    await once(anon, 'connect');
    await sleep(20);
    const updatesBefore = statusUpdates;
    anon.emit('viewer-status', { available: true });
    await sleep(30);
    assert.equal(statusUpdates, updatesBefore, 'unauthenticated viewer-status must not update agent status');
    anon.close();
});

test('rollback restores working folders and agents when a later restore step throws', async () => {
    botFiles('keeper2', 'saved memory');
    await control.createAgent(settingsFor('keeper2'));
    assert.equal((await ask('save-session', { name: 'rollback_live' })).success, true);
    sessions.saveSession({
        name: 'rollback_target',
        agents: [
            { name: 'keeper2', settings: settingsFor('keeper2'), connected: true },
            { name: 'intruder', settings: settingsFor('intruder'), connected: true },
        ],
        world: WORLD,
    });
    write(path.join(bots, 'keeper2', 'memory.json'), JSON.stringify({ memory: 'working state preserved on rollback' }));
    // rollback_target's saved copy says "saved memory"; loading it would overwrite the working folder unless
    // the failed load restores the backup.
    state.failCreateName = 'intruder';
    let failed;
    try {
        failed = await ask('load-session', { name: 'rollback_target' });
    } finally {
        state.failCreateName = null;
    }
    assert.equal(failed.success, false);
    assert.match(failed.error, /create exploded/);
    assert.match(read(path.join(bots, 'keeper2', 'memory.json')), /working state preserved on rollback/);
    assert.equal(existsSync(path.join(bots, 'intruder')), false);
    assert.equal(status.name, 'rollback_live');
    assert.equal(status.autosave, true);
    assert.equal((await ask('get-settings', 'keeper2')).settings.profile.name, 'keeper2');
});

test('a failed load puts back what the agents wrote as they stopped', async () => {
    botFiles('exiter', 'exiter running');
    await control.createAgent(settingsFor('exiter'));
    assert.equal((await ask('save-session', { name: 'exit_live', overwrite: true })).success, true);
    sessions.saveSession({
        name: 'exit_target',
        agents: [{ name: 'exiter', settings: settingsFor('exiter'), connected: true }],
        world: WORLD,
    });
    // an agent saves its history as its process exits, which is after the load has asked it to stop
    state.destroyHook = (name) => {
        if (name === 'exiter') write(path.join(bots, 'exiter', 'memory.json'), JSON.stringify({ memory: 'written on exit' }));
    };
    state.restoreFailure = 'restore exploded';
    let failed;
    try {
        failed = await ask('load-session', { name: 'exit_target' });
    } finally {
        state.destroyHook = null;
        state.restoreFailure = null;
    }
    assert.equal(failed.success, false);
    assert.match(read(path.join(bots, 'exiter', 'memory.json')), /written on exit/);
});

test('a load reads and moves only the folders of the session\'s agents', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
    // a folder the load has no business with, which can't even be read
    write(path.join(bots, 'bystander', 'memory.json'), JSON.stringify({ memory: 'not part of any session' }));
    write(path.join(bots, 'bystander', 'private', 'notes.txt'), 'locked');
    chmodSync(path.join(bots, 'bystander', 'private'), 0o000);
    try {
        botFiles('mover', 'mover saved');
        sessions.saveSession({
            name: 'only_its_own',
            agents: [{ name: 'mover', settings: settingsFor('mover'), connected: true }],
            world: WORLD,
        });
        write(path.join(bots, 'mover', 'memory.json'), JSON.stringify({ memory: 'mover since' }));
        const loaded = await ask('load-session', { name: 'only_its_own' });
        assert.equal(loaded.success, true, loaded.error);
        assert.match(read(path.join(bots, 'mover', 'memory.json')), /mover saved/);
        const replaced = loaded.set_aside.filter(aside => /\.replaced-\d+$/.test(aside));
        assert.equal(replaced.length, 1);
        assert.match(replaced[0], /^mover\.replaced-\d+$/);
        assert.match(read(path.join(bots, replaced[0], 'memory.json')), /mover since/);
        // the rest are the folders of running agents the load ended, which are not in the session
        for (const aside of loaded.set_aside.filter(aside => !replaced.includes(aside))) {
            assert.match(aside, /\.removed-\d+$/);
            assert.ok(!aside.startsWith('bystander.'), aside);
        }
        assert.match(read(path.join(bots, 'bystander', 'memory.json')), /not part of any session/);
    } finally {
        chmodSync(path.join(bots, 'bystander', 'private'), 0o755);
    }
});
