// A MindServer with stand-ins for its bots' processes, for tests of what goes between a page and a bot. Import it
// before anything that reads the control token.
import { once } from 'node:events';
import path from 'node:path';
import { io } from 'socket.io-client';
import { setSettings } from '../../src/agent/settings.js';
import rootSettings from '../../settings.js';
import { tempDir } from './temp_dir.js';

delete process.env.MINDCRAFT_CONTROL_TOKEN;
delete process.env.MINDCRAFT_BIND_HOST;
const mindserver = await import('../../src/mindcraft/mindserver.js');

/**
 * Starts a MindServer for one test, on a port of its own.
 * @param {object} t - the test
 * @param {object} [options] - createMindServer's, laid over a set that starts and stops nothing
 * @returns {Promise<object>} `dir`, the bots' folder; `page()`, a socket as the page has, whose `ask(event, ...args)`
 *   resolves with the answer; `bot(name, settings)`, the socket of a bot's process that is in the game
 */
export async function pageServer(t, options = {}) {
    for (const method of ['log', 'warn']) t.mock.method(console, method, () => {});
    const dir = tempDir('page-server-');
    const control = { getAgentProcess() {}, startAgent: () => Promise.resolve({ success: true }), stopAgent() {}, setRestartMessage() {} };
    const server = mindserver.createMindServer(false, 0, { bots_dir: path.join(dir, 'bots'), sessions_dir: path.join(dir, 'sessions'), agent_control: control, ...options });
    if (!server.listening) await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}`;
    const sockets = [];
    t.after(async () => {
        for (const socket of sockets) socket.disconnect();
        await mindserver.closeMindServer();
        setSettings({});
    });
    const open = async auth => {
        const socket = io(url, { auth, forceNew: true, reconnection: false });
        sockets.push(socket);
        await once(socket, 'connect');
        socket.ask = (event, ...args) => new Promise(resolve => socket.emit(event, ...args, resolve));
        return socket;
    };
    return {
        dir: path.join(dir, 'bots'), url, page: () => open({}),
        async bot(name, settings = {}) {
            mindserver.registerAgent({ ...rootSettings, ...settings, profile: { name, model: 'openai/none', ...settings.profile } }, 3000, `token-${name}`);
            const socket = await open({ agentToken: `token-${name}` });
            socket.emit('login-agent', name);
            await socket.ask('get-settings', name); // answered once the login was handled
            return socket;
        },
    };
}
