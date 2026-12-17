// MindServer control/agent authentication gates for the new UI, session, firehose and history events.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { io as connect } from 'socket.io-client';
import {
    createMindServer,
    registerAgent,
    closeMindServer,
    profileDefaults,
} from '../src/mindcraft/mindserver.js';

const TOKEN = 'test-control-token-123';
const savedToken = process.env.MINDCRAFT_CONTROL_TOKEN;
const savedHost = process.env.MINDCRAFT_BIND_HOST;
process.env.MINDCRAFT_CONTROL_TOKEN = TOKEN;
delete process.env.MINDCRAFT_BIND_HOST;

const dir = mkdtempSync(path.join(tmpdir(), 'ce-mindserver-auth-'));
const server = createMindServer(false, 0, {
    bots_dir: path.join(dir, 'bots'),
    sessions_dir: path.join(dir, 'sessions'),
});
await once(server, 'listening');
const PORT = server.address().port;
const ORIGIN = `http://127.0.0.1:${PORT}`;

function agentSettings(name) {
    return {
        profile: { name, model: 'test-model', modes: { self_preservation: true } },
        host: '127.0.0.1', port: 25565, minecraft_version: 'auto', auth: 'offline',
        render_bot_view: false,
    };
}
registerAgent(agentSettings('AuthBot'), 3111, 'agent-token-authbot');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const ack = (socket, event, ...args) => new Promise(resolve => socket.emit(event, ...args, resolve));

function connectSocket(options) {
    const socket = connect(ORIGIN, { transports: ['websocket'], reconnection: false, ...options });
    return new Promise((resolve, reject) => {
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', reject);
    });
}

after(async () => {
    await closeMindServer();
    rmSync(dir, { recursive: true, force: true });
    if (savedToken === undefined) delete process.env.MINDCRAFT_CONTROL_TOKEN;
    else process.env.MINDCRAFT_CONTROL_TOKEN = savedToken;
    if (savedHost === undefined) delete process.env.MINDCRAFT_BIND_HOST;
    else process.env.MINDCRAFT_BIND_HOST = savedHost;
});

test('new HTTP pages and HUD route require the control token or cookie', async () => {
    for (const route of ['/history.html', '/firehose.html', '/assets/hud/heart_full.png']) {
        const res = await fetch(ORIGIN + route, { redirect: 'manual' });
        assert.equal(res.status, 401, `${route} without a token must be refused`);
    }
    const bad = await fetch(`${ORIGIN}/history.html?token=wrong`, { redirect: 'manual' });
    assert.equal(bad.status, 401);

    const root = await fetch(`${ORIGIN}/?token=${TOKEN}`, { redirect: 'manual' });
    assert.equal(root.status, 302);
    assert.match(root.headers.get('set-cookie') || '', new RegExp(`mindcraft_control=${TOKEN}`));
    assert.equal(root.headers.get('location'), '/');

    for (const route of ['/history.html', '/firehose.html']) {
        const login = await fetch(`${ORIGIN}${route}?token=${TOKEN}`, { redirect: 'manual' });
        assert.equal(login.status, 302);
        assert.match(login.headers.get('set-cookie') || '', new RegExp(`mindcraft_control=${TOKEN}`));
        assert.equal(login.headers.get('location'), route);
        const page = await fetch(ORIGIN + route, { headers: { Cookie: `mindcraft_control=${TOKEN}` } });
        assert.equal(page.status, 200);
        assert.match(await page.text(), /<title>/);
    }
    const hud = await fetch(`${ORIGIN}/assets/hud/heart_full.png`, { headers: { Cookie: `mindcraft_control=${TOKEN}` } });
    assert.ok([200, 404].includes(hud.status), 'authorized HUD route is not rejected');
});

test('control socket events are refused without the control token', async t => {
    const anon = await connectSocket({});
    t.after(() => anon.close());
    const events = [
        ['get-sessions'],
        ['save-session', { name: 'x' }],
        ['load-session', { name: 'x' }],
        ['end-session', {}],
        ['set-autosave', true],
        ['get-profile-defaults', 'assistant'],
        ['get-firehose', {}],
        ['get-saved-firehose', 'x', {}],
        ['get-bot-history', '', {}],
        ['get-commands', 'AuthBot'],
        ['get-history', 'AuthBot', {}],
        ['run-command', 'AuthBot', { name: 'stats' }],
        ['set-mode', 'AuthBot', 'hunting', true],
        ['get-agent-statuses'],
        ['get-settings', 'AuthBot'],
    ];
    for (const [event, ...args] of events) {
        const res = await ack(anon, event, ...args);
        assert.ok(res && res.error, `${event} must be rejected without control auth`);
    }
    for (const [event, ...args] of [
        ['set-view', 'AuthBot', true],
        ['set-agent-settings', 'AuthBot', agentSettings('AuthBot')],
        ['listen-to-agents'],
    ]) {
        const controlError = new Promise(resolve => anon.once('control-error', resolve));
        anon.emit(event, ...args);
        assert.match((await controlError).error, /Unauthorized/);
    }
});

test('valid control token and cookie both authorize control events', async t => {
    const tokenSocket = await connectSocket({ auth: { controlToken: TOKEN } });
    const cookieSocket = await connectSocket({ extraHeaders: { Cookie: `mindcraft_control=${TOKEN}` } });
    t.after(() => { tokenSocket.close(); cookieSocket.close(); });
    for (const socket of [tokenSocket, cookieSocket]) {
        const list = await ack(socket, 'get-sessions');
        assert.ok(Array.isArray(list.sessions), JSON.stringify(list));
        assert.equal(list.current.name, null);
    }
});

test('agent sockets can use their own agent token but not control events', async t => {
    const agent = await connectSocket({ auth: { agentToken: 'agent-token-authbot' } });
    t.after(() => agent.close());
    const settings = await ack(agent, 'get-settings', 'AuthBot');
    assert.equal(settings.settings.profile.name, 'AuthBot');
    assert.ok(!settings.error);

    const control = await ack(agent, 'get-sessions');
    assert.match(control.error, /Unauthorized MindServer control request/);

    agent.emit('connect-agent-process', 'AuthBot');
    agent.emit('modes-changed', [{ name: 'hunting', on: true }]);
    await sleep(30);

    const controller = await connectSocket({ auth: { controlToken: TOKEN } });
    t.after(() => controller.close());
    const afterModes = await ack(controller, 'get-settings', 'AuthBot');
    assert.equal(afterModes.settings.profile.modes.hunting, true);

    const bad = await connectSocket({ auth: { agentToken: 'wrong-token' } });
    t.after(() => bad.close());
    const denied = await ack(bad, 'get-settings', 'AuthBot');
    assert.match(denied.error, /Unauthorized agent/);
});

test('bot output needs the agent token, is sanitized, and feeds the firehose for control only', async t => {
    const agent = await connectSocket({ auth: { agentToken: 'agent-token-authbot' } });
    const control = await connectSocket({ auth: { controlToken: TOKEN } });
    const anon = await connectSocket({});
    t.after(() => { agent.close(); control.close(); anon.close(); });

    const seen = [];
    control.on('bot-output', (name, message) => seen.push(['control', name, message]));
    anon.on('bot-output', (name, message) => seen.push(['anon', name, message]));
    agent.emit('connect-agent-process', 'AuthBot');
    agent.emit('bot-output', 'AuthBot', 'hello <script>alert(1)</script>');
    await sleep(60);
    assert.deepEqual(seen, [['control', 'AuthBot', 'hello ＜script>alert(1)＜/script>']]);

    const page = await ack(control, 'get-firehose', {});
    assert.ok(page.events.some(event => event.from === 'AuthBot' && event.text.includes('＜script>')));
    assert.equal((await ack(anon, 'get-firehose', {})).error !== undefined, true);

    // A control socket must not be able to forge an agent's bot-output.
    control.emit('bot-output', 'AuthBot', 'forged');
    await sleep(40);
    assert.equal(seen.some(([, , message]) => message === 'forged'), false);
});

test('profile defaults follow the CE JSON templates and XML overrides', () => {
    const tools = profileDefaults('assistant', { use_function_calling: true });
    assert.match(tools.conversing, /<conversing>|<system>|Conversation/i);
    assert.ok(tools.modes);
    assert.equal(typeof tools.modes, 'object');
    // A legacy text-command profile with auto format keeps the JSON default template.
    const legacy = profileDefaults('assistant', { use_function_calling: false, prompt_format: 'auto' });
    assert.notEqual(legacy.conversing, tools.conversing);
    assert.doesNotMatch(legacy.conversing, /<system>|<conversing>/);
    // Explicit xml format selects the legacy command XML templates.
    const xml = profileDefaults('assistant', { use_function_calling: false, prompt_format: 'xml' });
    assert.match(xml.conversing, /<system>|<conversing>/);
    assert.throws(() => profileDefaults('nope'), /Unknown base profile/);
});
