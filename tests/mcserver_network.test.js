import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import mc from 'minecraft-protocol';
import { findServers, getServer, serverInfo } from '../src/mindcraft/mcserver.js';

async function silentListeners(t, count) {
    for (let attempt = 0; attempt < 20; attempt++) {
        const servers = [];
        const sockets = new Set();
        let startPort;
        try {
            for (let index = 0; index < count; index++) {
                const server = net.createServer(socket => {
                    sockets.add(socket);
                    socket.on('data', () => {});
                    socket.on('close', () => sockets.delete(socket));
                });
                server.listen(index === 0 ? 0 : startPort + index, '127.0.0.1');
                await once(server, 'listening');
                servers.push(server);
                startPort ??= server.address().port;
            }
        } catch (error) {
            await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
            if (error.code === 'EADDRINUSE' || error.code === 'ERR_SOCKET_BAD_PORT') continue;
            throw error;
        }
        t.after(async () => {
            for (const socket of sockets) socket.destroy();
            await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
        });
        return { startPort, sockets };
    }
    throw new Error('Could not allocate consecutive loopback ports');
}

async function waitForSocketCleanup(sockets) {
    for (let attempt = 0; sockets.size && attempt < 50; attempt++)
        await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(sockets.size, 0, 'completed pings must not retain connections');
}

test('ping timeout closes a silent TCP connection', { timeout: 5000 }, async t => {
    const { startPort, sockets } = await silentListeners(t, 1);
    assert.equal(await serverInfo('127.0.0.1', startPort, 100), null);
    await waitForSocketCleanup(sockets);
});

test('bounded scan releases ping connections across worker batches', { timeout: 5000 }, async t => {
    const { startPort, sockets } = await silentListeners(t, 6);
    const result = await findServers('127.0.0.1', false, 100, {
        startPort, endPort: startPort + 5, concurrency: 2, pingTimeout: 100,
    });
    assert.deepEqual(result, []);
    await waitForSocketCleanup(sockets);
});

test('discovery and early exit preserve Minecraft server metadata', { timeout: 10000 }, async t => {
    const server = mc.createServer({
        host: '127.0.0.1', port: 0, version: '1.21.1',
        'online-mode': false, motd: 'Discovery regression test', hideErrors: true,
    });
    await once(server, 'listening');
    t.after(async () => {
        const closed = once(server, 'close');
        // Also close the raw TCP probes, which never send a handshake.
        const clients = Object.values(server.clients);
        server.close();
        for (const client of clients) {
            client.socket.destroy();
            clearTimeout(client.closeTimer);
        }
        await closed;
    });
    const port = server.socketServer.address().port;
    for (const earlyExit of [false, true]) {
        const found = await findServers('127.0.0.1', earlyExit, 100, {
            startPort: port, endPort: port, concurrency: 2, pingTimeout: 1000,
        });
        assert.equal(found.length, 1);
        assert.equal(found[0].port, port);
        assert.equal(found[0].name, 'Discovery regression test');
        assert.equal(found[0].version, '1.21.1');
    }
});

// A server that sends its status `delayMs` after it is asked, and answers the ping that follows only if `pongs`.
async function statusServer(t, { delayMs = 0, pongs = true } = {}) {
    const frame = (id, body) => Buffer.concat([Buffer.from([body.length + 1, id]), body]);
    const status = Buffer.from(JSON.stringify({ version: { name: '1.21.1', protocol: 767 }, description: 'Slow' }));
    const sockets = new Set();
    const server = net.createServer(socket => {
        sockets.add(socket);
        socket.on('error', () => {});
        socket.on('close', () => sockets.delete(socket));
        let received = Buffer.alloc(0), handshaken = false;
        socket.on('data', data => {
            received = Buffer.concat([received, data]);
            // Each packet: its length and its id, one byte each (all of these are short), then the rest.
            while (received.length && received.length > received[0]) {
                const packet = received.subarray(1, received[0] + 1);
                received = received.subarray(received[0] + 1);
                if (!handshaken) handshaken = true;
                else if (packet[0] === 0) setTimeout(() => socket.write(frame(0, Buffer.concat([Buffer.from([status.length]), status]))), delayMs);
                else if (pongs) socket.write(frame(1, packet.subarray(1)));
            }
        });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => { for (const socket of sockets) socket.destroy(); server.close(resolve); }));
    return server.address().port;
}

test('a server that takes over a second to answer is found', { timeout: 20000 }, async t => {
    const port = await statusServer(t, { delayMs: 1500 });
    assert.equal((await getServer('127.0.0.1', port, 'auto')).version, '1.21.1');
});

test('a server that never answers the ping after its status is found', { timeout: 20000 }, async t => {
    const port = await statusServer(t, { pongs: false });
    assert.equal((await getServer('127.0.0.1', port, 'auto')).version, '1.21.1');
});

test('a port nothing listens on is reported without waiting for the limit', { timeout: 20000 }, async t => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address();
    await new Promise(resolve => server.close(resolve));
    // The limit never passes here, so only the refused connection can end the wait.
    const realSetTimeout = globalThis.setTimeout;
    t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => realSetTimeout(fn, ms === 5000 ? 60_000 : ms, ...args));
    await assert.rejects(getServer('127.0.0.1', port, 'auto'), /MC server not found/);
});
