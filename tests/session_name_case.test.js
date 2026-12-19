// A session's name is its folder's, and folders on Windows and macOS don't tell case apart. So the MindServer
// and the Save dialog agree: a name is taken whatever its case, and saving over a session takes its exact name.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { io as connect } from 'socket.io-client';
import * as sessions from '../src/mindcraft/sessions.js';
import * as mindserver from '../src/mindcraft/mindserver.js';
import { pageText, pageFunctions } from './helpers/page_script.js';

for (const method of ['log', 'warn', 'error']) console[method] = () => {};
const savedToken = process.env.MINDCRAFT_CONTROL_TOKEN;
const savedHost = process.env.MINDCRAFT_BIND_HOST;
delete process.env.MINDCRAFT_CONTROL_TOKEN;
delete process.env.MINDCRAFT_BIND_HOST;

const root = mkdtempSync(path.join(tmpdir(), 'ce-session-name-case-'));
const bots = path.join(root, 'bots');
const saves = path.join(root, 'sessions');
sessions.setDirs({ bots, sessions: saves });
const WORLD = { host: '127.0.0.1', port: 25565, minecraft_version: 'auto', auth: 'offline' };

const server = mindserver.createMindServer(false, 0, {
    bots_dir: bots, sessions_dir: saves, autosave_ms: 60000,
    agent_control: { async destroyAgentAndWait() {}, getAgentProcess() {} },
});
await once(server, 'listening');
const socket = connect(`http://127.0.0.1:${server.address().port}`, { transports: ['websocket'], reconnection: false });
await once(socket, 'connect');
const ask = (event, ...args) => new Promise(resolve => socket.emit(event, ...args, resolve));

after(async () => {
    socket.close();
    await mindserver.closeMindServer();
    rmSync(root, { recursive: true, force: true });
    if (savedToken === undefined) delete process.env.MINDCRAFT_CONTROL_TOKEN;
    else process.env.MINDCRAFT_CONTROL_TOKEN = savedToken;
    if (savedHost === undefined) delete process.env.MINDCRAFT_BIND_HOST;
    else process.env.MINDCRAFT_BIND_HOST = savedHost;
});

test('a name that differs from a session\'s only in case is refused, with or without overwrite', async () => {
    sessions.saveSession({ name: 'Run', agents: [], world: WORLD });
    for (const overwrite of [false, true]) {
        const res = await ask('save-session', { name: 'run', overwrite });
        assert.equal(res.success, false);
        assert.notEqual(res.exists, true, 'it is not this name that exists, so overwriting it is no answer');
        assert.match(res.error, /Run/);
    }
    assert.deepEqual(readdirSync(saves).filter(name => name.toLowerCase() === 'run'), ['Run']);
    // the session's own name is saved over as before
    assert.equal((await ask('save-session', { name: 'Run', overwrite: true })).success, true);
    assert.equal((await ask('save-session', { name: 'Run' })).success, true);
});

test('a copy is named past the names taken in any case', () => {
    sessions.saveSession({ name: 'trip', agents: [], world: WORLD });
    sessions.saveSession({ name: 'Trip_2', agents: [], world: WORLD });
    assert.equal(sessions.nextCopyName('trip'), 'trip_3');
});

test('the Save dialog offers to overwrite only a session of that exact name, and refuses one that differs in case', () => {
    const html = pageText('index.html');
    const el = () => ({ value: '', textContent: '', disabled: false });
    const els = { saveName: el(), saveWarn: el(), saveGo: el() };
    const scope = {
        sessionList: [{ name: 'Run' }, { name: 'other' }],
        sessionState: { name: 'other' },
        currentAgents: [{ name: 'bot', host: 'h', port: 1 }],
        byId: (id) => els[id],
        sameName: (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase(),
    };
    const { drawSaveWarn } = pageFunctions(html, ['drawSaveWarn'], scope);
    const draw = (name) => { els.saveName.value = name; drawSaveWarn(); return { warn: els.saveWarn.textContent, go: els.saveGo.textContent, disabled: els.saveGo.disabled }; };

    const exact = draw('Run');
    assert.equal(exact.go, 'Overwrite');
    assert.equal(exact.disabled, false);

    const twin = draw('run');
    assert.equal(twin.go, 'Save');
    assert.equal(twin.disabled, true);
    assert.match(twin.warn, /Run/);

    const own = draw('other');
    assert.deepEqual(own, { warn: '', go: 'Save', disabled: false });
    const ownTwin = draw('Other');
    assert.equal(ownTwin.disabled, true);

    assert.deepEqual(draw('fresh'), { warn: '', go: 'Save', disabled: false });
});
