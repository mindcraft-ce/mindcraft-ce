import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import mc from 'minecraft-protocol';
import { io } from 'socket.io-client';
import { getServer } from '../src/mindcraft/mcserver.js';
import { getIO, getServer as getMindServer } from '../src/mindcraft/mindserver.js';
import { createAgent, destroyAgent, getAgentProcess, init } from '../src/mindcraft/mindcraft.js';
import { AgentProcess } from '../src/process/agent_process.js';

test('proxy ping metadata does not override the explicit client version', { timeout: 10000 }, async t => {
    let advertised = '1.21.11';
    const server = mc.createServer({
        host: '127.0.0.1',
        port: 0,
        version: '1.21.11',
        'online-mode': false,
        beforePing: response => {
            response.version.name = advertised;
            return response;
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
    const host = '127.0.0.1';
    const port = server.socketServer.address().port;
    assert.equal((await getServer(host, port, 'auto')).version, '1.21.11');
    assert.equal((await getServer(host, port, '1.21.11')).version, '1.21.11');

    advertised = '1.19.1';
    await assert.rejects(getServer(host, port, '1.21.11'), /version is incorrect/);
    advertised = 'Proxy';
    assert.equal((await getServer(host, port, '1.21.11')).version, null);
    await assert.rejects(getServer(host, port, 'auto'), /could not be determined/);

    advertised = '26.3';
    assert.equal((await getServer(host, port, '1.21.11')).version, '26.3');
    await init(false, 0, false);
    t.after(() => new Promise(resolve => getIO().close(resolve)));
    t.mock.method(AgentProcess.prototype, 'start', () => {});
    const name = 'ProxyTester';
    const agent = await createAgent({ host, port, minecraft_version: '1.21.11', profile: { name } });
    t.after(() => destroyAgent(name));
    assert.equal(agent.success, true);
    const client = io('http://127.0.0.1:' + getMindServer().address().port, {
        auth: { agentToken: getAgentProcess(name).process_token },
        reconnection: false,
    });
    t.after(() => client.close());
    await once(client, 'connect');
    const result = await client.timeout(3000).emitWithAck('get-settings', name);
    assert.equal(result.settings.minecraft_version, '1.21.11');
});
