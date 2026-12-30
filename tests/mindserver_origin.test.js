// Whose web pages get a socket from the MindServer: its own, and no other page that is open in the same browser.
// Real connections to a MindServer on a port of its own, with the headers a browser sends.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { io as connect } from 'socket.io-client';
import { createMindServer, closeMindServer } from '../src/mindcraft/mindserver.js';

const TOKEN = 'test-control-token-123';
const saved = { MINDCRAFT_CONTROL_TOKEN: process.env.MINDCRAFT_CONTROL_TOKEN, MINDCRAFT_BIND_HOST: process.env.MINDCRAFT_BIND_HOST };
const setEnv = values => {
    for (const [name, value] of Object.entries(values)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
};
test.after(() => setEnv(saved));

/** Starts a MindServer for one test. `warned` gathers what it logs of refused connections. */
async function start(t, { token, bind } = {}) {
    setEnv({ MINDCRAFT_CONTROL_TOKEN: token, MINDCRAFT_BIND_HOST: bind });
    const warned = [];
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', text => warned.push(text));
    const dir = mkdtempSync(path.join(tmpdir(), 'ce-mindserver-origin-'));
    const server = createMindServer(false, 0, { bots_dir: path.join(dir, 'bots'), sessions_dir: path.join(dir, 'sessions') });
    if (!server.listening) await once(server, 'listening');
    t.after(async () => {
        await closeMindServer();
        rmSync(dir, { recursive: true, force: true });
    });
    return { port: server.address().port, warned };
}

/** Whether a WebSocket with these headers gets in and may control the agents: true, or why not. */
async function byWebSocket(t, port, headers) {
    const socket = connect(`http://127.0.0.1:${port}`, { transports: ['websocket'], reconnection: false, forceNew: true, extraHeaders: headers });
    t.after(() => socket.disconnect());
    const refused = await new Promise(resolve => {
        socket.once('connect', () => resolve(null));
        socket.once('connect_error', error => resolve(error.message));
    });
    if (refused) return refused;
    const answer = await socket.timeout(5000).emitWithAck('get-sessions');
    return answer.error ?? true;
}

/** Whether polling, the way Socket.IO begins without a WebSocket, gets a session with these headers. */
const byPolling = (t, port, headers) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/socket.io/?EIO=4&transport=polling', headers }, response => {
        response.resume();
        resolve(response.statusCode === 200 ? true : `status ${response.statusCode}`);
    }).once('error', reject);
});

for (const [transport, getsIn] of [['websocket', byWebSocket], ['polling', byPolling]]) {
    test(`a page of another site gets no socket (${transport})`, async t => {
        const { port } = await start(t);
        for (const origin of ['https://site.example', 'http://localhost:1', `http://127.0.0.1.site.example:${port}`, 'null', 'file://'])
            assert.notEqual(await getsIn(t, port, { Origin: origin }), true, origin);
    });

    test(`another site's name that leads to this computer is not the MindServer's (${transport})`, async t => {
        const { port } = await start(t);
        const host = `site.example:${port}`;
        assert.notEqual(await getsIn(t, port, { Host: host, Origin: `http://${host}` }), true);
        // A browser sends no Origin when a page polls the site it came from.
        assert.notEqual(await getsIn(t, port, { Host: host }), true);
    });

    test(`the MindServer's own page gets one, by each of its local names (${transport})`, async t => {
        const { port } = await start(t);
        for (const name of ['localhost', '127.0.0.1', '[::1]'])
            assert.equal(await getsIn(t, port, { Host: `${name}:${port}`, Origin: `http://${name}:${port}` }), true, name);
    });

    test(`an agent's process or a script, which names no page, gets one (${transport})`, async t => {
        const { port } = await start(t);
        assert.equal(await getsIn(t, port, {}), true);
    });
}

test('with a token the page opens by the computer\'s address or name, and through a proxy', async t => {
    const { port } = await start(t, { token: TOKEN, bind: '0.0.0.0' });
    const cookie = { Cookie: `mindcraft_control=${TOKEN}` };
    for (const [host, origin] of [
        [`192.0.2.7:${port}`, `http://192.0.2.7:${port}`],
        [`games-room.local:${port}`, `http://games-room.local:${port}`],
        ['bots.example.com', 'https://bots.example.com'], // the proxy speaks TLS to the browser, and not to the MindServer
    ]) assert.equal(await byWebSocket(t, port, { Host: host, Origin: origin, ...cookie }), true, host);
    // A browser sends the cookie along for a page on a sibling of the proxy's name.
    assert.notEqual(await byWebSocket(t, port, { Host: 'bots.example.com', Origin: 'https://other.example.com', ...cookie }), true);
    assert.match(await byWebSocket(t, port, { Host: 'bots.example.com', Origin: 'https://bots.example.com' }), /Unauthorized/);
});

test('a refused connection is logged once, with both addresses', async t => {
    const { port, warned } = await start(t);
    for (let i = 0; i < 3; i++) await byWebSocket(t, port, { Origin: 'https://site.example' });
    assert.equal(warned.length, 1, warned.join('\n'));
    assert.match(warned[0], new RegExp(`https://site\\.example.*127\\.0\\.0\\.1:${port}`));
});
