import { randomBytes } from 'node:crypto';
import { createMindServer, registerAgent, numStateListeners, getAgentSettings, serverIsUnknown, setAgentServer } from './mindserver.js';
import { AgentProcess } from '../process/agent_process.js';
import { getServer } from './mcserver.js';
import open from 'open';
import { mindServerClientUrl, resolveControlToken } from './security.js';
import { validAgentName } from './sessions.js';

let mindserver;
let connected = false;
let agent_processes = Object.create(null);
let agent_count = 0;
let mindserver_port = 8080;

export async function waitForServerListening(server) {
    if (server.listening) return;

    await new Promise((resolve, reject) => {
        const onListening = () => {
            cleanup();
            resolve();
        };
        const onError = (error) => {
            cleanup();
            reject(error);
        };
        const cleanup = () => {
            server.off('listening', onListening);
            server.off('error', onError);
        };

        server.once('listening', onListening);
        server.once('error', onError);
    });
}

export async function init(host_public=false, port=8080, auto_open_ui=true) {
    if (connected) {
        console.error('Already initiliazed!');
        return;
    }
    mindserver = createMindServer(host_public, port);
    await waitForServerListening(mindserver);
    mindserver_port = mindserver.address().port;
    connected = true;
    if (auto_open_ui) {
        setTimeout(() => {
            // check if browser listener is already open
            if (numStateListeners() === 0) {
                const url = new URL(mindServerClientUrl(mindserver_port, host_public));
                const token = resolveControlToken(host_public);
                if (token) url.searchParams.set('token', token);
                void open(url.href).catch(() => {
                    console.error('Could not open the MindServer UI automatically.');
                });
            }
        }, 3000);
    }
}

/**
 * Works out from an agent's settings the Minecraft server it is to connect to: the host and port as the server
 * answers (port -1 searches the LAN), and the version as the server reports it when it is 'auto'. Done before every
 * start that isn't a restart of a running agent, so the agent's process reads them resolved. The settings themselves
 * stay as they were set. If the server can't be reached, what they ask for ('auto', -1) is answered, so the next
 * start looks again; the agent tries to connect anyway, and works out an 'auto' version itself when it does.
 */
async function serverFor(settings) {
    const requested_version = settings.minecraft_version;
    let server;
    try {
        server = await getServer(settings.host, settings.port, requested_version);
    } catch (error) {
        console.warn(`Could not reach the Minecraft server at ${settings.host}:${settings.port}: ${error.message}`);
        console.warn(`The agent ${settings.profile?.name ?? ''} will try to connect anyway; its next start will look for the server again.`);
        return { host: settings.host, port: settings.port, minecraft_version: requested_version };
    }
    return {
        host: server.host,
        port: server.port,
        // Keep an explicitly configured client version: behind a protocol-translating
        // proxy the detected version is the backend server version, which the client
        // cannot speak directly.
        minecraft_version: requested_version === 'auto' ? server.version : requested_version,
    };
}

/** Looks for an agent's server again after its settings changed, for a process about to read them. */
export async function findAgentServer(agentName) {
    const settings = getAgentSettings(agentName);
    if (settings) setAgentServer(agentName, settings, await serverFor(settings));
}

/**
 * Registers an agent and starts its process. options.load_memory and options.init_message take the place of the
 * settings' own for this start only, and are not kept in them: init_message null starts it without a prompt.
 * options.note is put in its recent behaviors log, which it reads with its next prompt. options.start false registers
 * it without starting its process: it is on the page as a stopped agent, and starts when it is connected there.
 */
export async function createAgent(settings, options = {}) {
    if (!settings || typeof settings !== 'object' || !settings.profile || typeof settings.profile !== 'object') {
        console.error('Agent name is required in profile');
        return {
            success: false,
            error: 'Agent name is required in profile'
        };
    }
    const raw_name = settings.profile.name;
    if (!raw_name) {
        console.error('Agent name is required in profile');
        return {
            success: false,
            error: 'Agent name is required in profile'
        };
    }
    if (!validAgentName(raw_name)) {
        return {
            success: false,
            error: `Invalid agent name: ${String(raw_name)}`
        };
    }
    settings = JSON.parse(JSON.stringify(settings));
    let agent_name = settings.profile.name;
    const agentIndex = agent_count++;
    const viewer_port = 3000 + agentIndex;
    const process_token = randomBytes(32).toString('hex');
    let load_memory = options.load_memory ?? (settings.load_memory || false);
    let init_message = options.init_message !== undefined ? options.init_message : (settings.init_message || null);
    const initial_options = { load_memory, init_message, note: options.note ?? null };

    // puts the agent on the page, with a process that is not started yet: to be started where `server` was found, or stopped
    const list = (server = null) => {
        registerAgent(settings, viewer_port, process_token, server);
        const agentProcess = new AgentProcess(agent_name, mindserver_port, process_token);
        agentProcess.count_id = agentIndex;
        agentProcess.setInitialOptions(initial_options);
        // settings that waited for a restart may name another server
        agentProcess.beforeRestart = () => (serverIsUnknown(agent_name) ? findAgentServer(agent_name) : null);
        return agentProcess;
    };

    if (options.start === false) {
        agent_processes[agent_name] = list();
        return { success: true, error: null };
    }

    try {
        // put on the page only once its server is known: its process reads the settings with it
        const agentProcess = list(await serverFor(settings));
        if (options.note) agentProcess.start(load_memory, init_message, agentIndex, options.note);
        else agentProcess.start(load_memory, init_message, agentIndex);
        agent_processes[agent_name] = agentProcess;
    } catch (error) {
        console.error(`Error creating agent ${agent_name}:`, error);
        destroyAgent(agent_name);
        return {
            success: false,
            error: error.message
        };
    }
    return {
        success: true,
        error: null
    };
}

export function getAgentProcess(agentName) {
    return Object.hasOwn(agent_processes, agentName) ? agent_processes[agentName] : undefined;
}

/** What the agent is prompted with at its next restart, once, in place of the word that it was restarted. */
export function setRestartMessage(agentName, message) {
    const process = getAgentProcess(agentName);
    if (process) process.restart_message = message === undefined ? undefined : message;
}

/**
 * Starts an agent's process, or restarts it if it is running, once its server is looked for (findAgentServer) from
 * the settings the MindServer holds for it: one created stopped, maybe with port -1, connects like one created
 * started. A stop or a destroy while the server is being asked cancels the start. Never rejects: a start that
 * could not be made is answered with {success: false, error}.
 */
export async function startAgent(agentName) {
    const agentProcess = getAgentProcess(agentName);
    if (!agentProcess) {
        console.error(`Cannot start agent ${agentName}; not found`);
        return { success: false, error: `Agent '${agentName}' not found.` };
    }
    const ticket = {};
    agentProcess.pending_start = ticket;
    try {
        await findAgentServer(agentName);
        if (agentProcess.pending_start !== ticket || getAgentProcess(agentName) !== agentProcess) return { success: true };
        agentProcess.pending_start = null;
        agentProcess.forceRestart();
        return { success: true };
    } catch (error) {
        console.error(`Could not start agent ${agentName}:`, error);
        return { success: false, error: error.message };
    }
}

export function stopAgent(agentName) {
    getAgentProcess(agentName)?.stop();
}

export function destroyAgent(agentName) {
    const process = getAgentProcess(agentName);
    if (process) {
        process.stop();
        delete agent_processes[agentName];
    }
}

/** Stops an agent for good and waits for its process to be gone, so that its files are no longer written. */
export async function destroyAgentAndWait(agentName) {
    const agentProcess = getAgentProcess(agentName);
    if (!agentProcess) return;
    // Keep the process entry until it has really stopped: a concurrent destroy returns the
    // same wait, and a create with the same name cannot start while it is still dying.
    try {
        await agentProcess.stopAndWait();
    } catch (err) {
        const child = agentProcess.process;
        if (!child || (child.exitCode === null && child.signalCode === null)) {
            // A timeout is not proof that the process exited. Keep the entry until it really does, so a
            // session restore or same-name replacement cannot start writing beside the old process.
            if (child) {
                child.once?.('exit', () => {
                    if (agent_processes[agentName] === agentProcess) delete agent_processes[agentName];
                });
            }
            throw err;
        }
        // It exited while the timeout was firing: confirmed gone, so fall through and drop the entry.
    }
    if (agent_processes[agentName] === agentProcess) delete agent_processes[agentName];
}

export function shutdown() {
    console.log('Shutting down');
    for (let agentName in agent_processes) {
        agent_processes[agentName].stop();
    }
    setTimeout(() => {
        process.exit(0);
    }, 2000);
}
