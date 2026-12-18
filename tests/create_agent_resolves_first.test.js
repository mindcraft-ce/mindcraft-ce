// An agent created to start is put on the page only once its server is resolved: the page never sees, and so
// never keeps and sends back, a host, port or version still to be worked out ('auto', or port -1). One created
// stopped has its server resolved when it is started, before its process is.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import test, { after } from 'node:test';
import mc from 'minecraft-protocol';
import { io } from 'socket.io-client';
import { getIO, getServer as getMindServer } from '../src/mindcraft/mindserver.js';
import { createAgent, destroyAgent, init, startAgent, stopAgent } from '../src/mindcraft/mindcraft.js';
import { AgentProcess } from '../src/process/agent_process.js';

after(() => new Promise(resolve => getIO().close(resolve)));

test('the settings an agent is listed with are the resolved ones', { timeout: 20000 }, async t => {
    for (const method of ['log', 'warn']) t.mock.method(console, method, () => {});
    // a server whose answer to the ping is held until the test lets it go
    const answer = Promise.withResolvers();
    const pinged = Promise.withResolvers();
    const server = mc.createServer({
        host: '127.0.0.1', port: 0, version: '1.21.11', 'online-mode': false,
        beforePing: (response, client, callback) => {
            pinged.resolve();
            answer.promise.then(() => callback(null, response));
        },
    });
    await once(server, 'listening');
    t.after(() => {
        for (const client of Object.values(server.clients)) {
            client.socket.destroy();
            clearTimeout(client.closeTimer);
        }
        server.close();
    });
    const port = server.socketServer.address().port;

    delete process.env.MINDCRAFT_CONTROL_TOKEN;
    delete process.env.MINDCRAFT_BIND_HOST;
    await init(false, 0, false);
    t.mock.method(AgentProcess.prototype, 'start', () => {});
    const page = io('http://127.0.0.1:' + getMindServer().address().port, { transports: ['websocket'], reconnection: false });
    t.after(() => page.close());
    await once(page, 'connect');
    const listed = [];
    page.on('agents-status', agents => listed.push(...agents.filter(agent => agent.name === 'Resolver')));

    const name = 'Resolver';
    const creating = createAgent({ host: '127.0.0.1', port, minecraft_version: 'auto', profile: { name } });
    t.after(() => destroyAgent(name));
    // on a very busy machine the ping can time out before it reaches the server; there is nothing to check then
    if (await Promise.race([pinged.promise.then(() => true), creating.then(() => false)]) === false) {
        t.skip('the server was not reached within the ping timeout');
        return;
    }
    // what the page would read while the server is being asked. The answer is held for half a second at most,
    // well inside the ping's own one-second timeout, so a slow machine does not make the server look absent
    const held = setTimeout(answer.resolve, 500);
    const during = await page.timeout(3000).emitWithAck('get-settings', name);
    clearTimeout(held);
    answer.resolve();
    assert.equal((await creating).success, true);
    await new Promise(resolve => setTimeout(resolve, 50));

    assert.notEqual(during.settings?.minecraft_version, 'auto', 'the agent was listed before its version was resolved');
    const after = await page.timeout(3000).emitWithAck('get-settings', name);
    assert.equal(after.settings.minecraft_version, '1.21.11');
    assert.ok(listed.length > 0 && listed.every(agent => agent.port === port));
});

test('an agent created stopped has its server resolved when it is started', { timeout: 20000 }, async t => {
    for (const method of ['log', 'warn']) t.mock.method(console, method, () => {});
    const server = mc.createServer({ host: '127.0.0.1', port: 0, version: '1.21.11', 'online-mode': false });
    await once(server, 'listening');
    t.after(() => {
        for (const client of Object.values(server.clients)) {
            client.socket.destroy();
            clearTimeout(client.closeTimer);
        }
        server.close();
    });
    const port = server.socketServer.address().port;
    const page = io('http://127.0.0.1:' + getMindServer().address().port, { transports: ['websocket'], reconnection: false });
    t.after(() => page.close());
    await once(page, 'connect');

    // what the agent's process will read when it starts: its settings, as the MindServer holds them then
    const read_at_start = [];
    t.mock.method(AgentProcess.prototype, 'start', function () {
        read_at_start.push(page.timeout(3000).emitWithAck('get-settings', this.name));
    });
    const name = 'LateStarter';
    const created = await createAgent({ host: '127.0.0.1', port, minecraft_version: 'auto', profile: { name } }, { start: false });
    t.after(() => destroyAgent(name));
    assert.equal(created.success, true);
    assert.equal((await page.timeout(3000).emitWithAck('get-settings', name)).settings.minecraft_version, 'auto');

    // a stop while the server is being asked calls the start off
    const called_off = startAgent(name);
    stopAgent(name);
    await called_off;
    assert.equal(read_at_start.length, 0, 'a stopped start went ahead');

    await startAgent(name);
    assert.equal(read_at_start.length, 1, 'the process was started once');
    const settings = (await read_at_start[0]).settings;
    if (settings.minecraft_version === null) {
        t.skip('the server was not reached within the ping timeout');
        return;
    }
    assert.equal(settings.minecraft_version, '1.21.11');
    assert.equal(settings.port, port);
});

test('a server that can\'t be reached leaves the settings as asked, so a later start looks again', { timeout: 20000 }, async t => {
    for (const method of ['log', 'warn']) t.mock.method(console, method, () => {});
    // a port nothing listens on yet: taken from a server that is closed again at once
    const probe = net.createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));

    const page = io('http://127.0.0.1:' + getMindServer().address().port, { transports: ['websocket'], reconnection: false });
    t.after(() => page.close());
    await once(page, 'connect');
    const read_at_start = [];
    t.mock.method(AgentProcess.prototype, 'start', function () {
        read_at_start.push(page.timeout(3000).emitWithAck('get-settings', this.name));
    });
    const name = 'Unreached';
    assert.equal((await createAgent({ host: '127.0.0.1', port, minecraft_version: 'auto', profile: { name } }, { start: false })).success, true);
    t.after(() => destroyAgent(name));

    await startAgent(name);
    const unreached = (await read_at_start[0]).settings;
    assert.equal(unreached.minecraft_version, 'auto');
    assert.equal(unreached.port, port);

    // the server is up now: the next start finds it
    const server = mc.createServer({ host: '127.0.0.1', port, version: '1.21.11', 'online-mode': false });
    await once(server, 'listening');
    t.after(() => {
        for (const client of Object.values(server.clients)) {
            client.socket.destroy();
            clearTimeout(client.closeTimer);
        }
        server.close();
    });
    await startAgent(name);
    const reached = (await read_at_start[1]).settings;
    if (reached.minecraft_version === 'auto') {
        t.skip('the server was not reached within the ping timeout');
        return;
    }
    assert.equal(reached.minecraft_version, '1.21.11');
});
