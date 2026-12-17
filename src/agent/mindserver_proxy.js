import { io } from 'socket.io-client';
import agentSettings, { setSettings } from './settings.js';
import rootSettings from '../../settings.js';
import { mindServerClientUrl } from '../mindcraft/security.js';

// agent's individual connection to the mindserver
// connect to the configured local MindServer address

class MindServerProxy {
    constructor() {
        if (MindServerProxy.instance) {
            return MindServerProxy.instance;
        }

        this.socket = null;
        this.connected = false;
        this.agents = [];
        this.convoManager = null;
        this.getFullState = null;
        this.commands = null;
        this.tools = null;
        MindServerProxy.instance = this;
    }

    async connect(name, port) {
        if (this.connected) return;

        this.name = name;
        const agentToken = process.env.MINDCRAFT_AGENT_TOKEN;
        if (!agentToken) {
            throw new Error('Missing MINDCRAFT_AGENT_TOKEN for MindServer agent authentication.');
        }
        this.socket = io(mindServerClientUrl(port), {
            auth: { agentToken },
        });

        await new Promise((resolve, reject) => {
            this.socket.once('connect', resolve);
            this.socket.once('connect_error', reject);
        });

        // Load this process's per-agent settings before importing the Agent
        // runtime. Several runtime modules snapshot settings during module
        // evaluation, so importing them before this handshake can freeze the
        // root/default values instead of the settings for this agent.
        const response = await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                reject(new Error('Settings request timed out after 5 seconds'));
            }, 5000);

            this.socket.emit('get-settings', name, (settingsResponse) => {
                clearTimeout(timeout);
                if (settingsResponse.error) {
                    reject(new Error(settingsResponse.error));
                    return;
                }
                resolve(settingsResponse);
            });
        });

        setSettings(response.settings);
        Object.assign(rootSettings, response.settings);

        // conversation.js, full_state.js and the commands pull in runtime modules that
        // read settings at module initialization time. Delay their import chains until
        // after the settings handshake has populated the child-process settings objects.
        const [{ default: convoManager }, { getFullState }, commands, tools] = await Promise.all([
            import('./conversation.js'),
            import('./library/full_state.js'),
            import('./commands/index.js'),
            import('./commands/tool_registry.js'),
        ]);
        this.convoManager = convoManager;
        this.getFullState = getFullState;
        this.commands = commands;
        this.tools = tools;

        this._registerSocketHandlers();
        this.connected = true;
        console.log(name, 'connected to MindServer');

        this.socket.emit('connect-agent-process', name);
    }

    _registerSocketHandlers() {
        this.socket.on('disconnect', () => {
            console.log('Disconnected from MindServer');
            this.connected = false;
            if (this.agent) {
                this.agent.cleanKill('Disconnected from MindServer. Killing agent process.');
            }
        });

        this.socket.on('agent-auth-error', ({ error } = {}) => {
            console.error(error || 'MindServer rejected agent authentication.');
        });

        this.socket.on('chat-message', (agentName, json) => {
            this.convoManager.receiveFromBot(agentName, json);
        });

        this.socket.on('agents-status', (agents) => {
            this.agents = agents;
            this.convoManager.updateAgents(agents);
        });

        this.socket.on('restart-agent', (agentName) => {
            console.log(`Restarting agent: ${agentName}`);
            this.agent?.cleanKill();
        });

        this.socket.on('send-message', (data) => {
            try {
                this.agent?.respondFunc(data.from, data.message);
            } catch (error) {
                console.error('Error: ', JSON.stringify(error, Object.getOwnPropertyNames(error)));
            }
        });

        this.socket.on('get-status', (callback) => {
            callback?.(this.agent?.getStatus?.() ?? { status: 'no answer' });
        });

        this.socket.on('get-full-state', (callback) => {
            try {
                if (!this.agent || !this.getFullState) {
                    callback(null);
                    return;
                }
                const state = this.getFullState(this.agent);
                callback(state);
            } catch (error) {
                console.error('Error getting full state:', error);
                callback(null);
            }
        });

        // the commands an agent has, as data, so the page can build a form for each without knowing them
        this.socket.on('get-commands', (callback) => {
            try { callback?.(this._commandSpec()); }
            catch (error) { console.error('Error building commands:', error); callback?.([]); }
        });

        // what the model is shown of the conversation right now: the turns still in context, and the memory
        // the older ones were summarized into. With {system_prompt: true} also the last conversation request's
        // system prompt, when the prompter keeps it.
        this.socket.on('get-history', (options, callback) => {
            if (typeof options === 'function') [options, callback] = [{}, options];
            try {
                const history = this.agent?.history;
                if (!history) return callback?.({ error: 'No history yet.' });
                const res = { turns: history.getHistory(), memory: history.memory ?? '' };
                if (options?.system_prompt) res.system_prompt = this.agent.prompter?.last_system_prompt ?? '';
                callback?.(res);
            } catch (error) {
                callback?.({ error: error.message });
            }
        });

        // a command picked in the MindServer page, as {name, params}. answers once it has finished, with what it reported
        this.socket.on('run-command', async (from, command, callback) => {
            try {
                if (!this.agent) return callback?.({ error: 'No agent.' });
                const name = String(command?.name ?? '').replace(/^!/, '').trim();
                if (!name) return callback?.({ error: 'The command has no name.' });
                const params = command?.params ?? {};
                if (params === null || typeof params !== 'object' || Array.isArray(params))
                    return callback?.({ error: 'Params must be an object of param names and values.' });
                const spec = this._commandSpec();
                if (!spec.some(item => item.name === name))
                    return callback?.({ error: `${name} is not an available command.` });
                const run = async () => this._commandResult(await this.tools.executeTool(this.agent, name, params));
                const message = name === 'newAction' && typeof params.prompt === 'string' ? params.prompt : null;
                const result = typeof this.agent.runUserCommand === 'function'
                    ? await this.agent.runUserCommand(from || 'ADMIN', '!' + name, run, message)
                    : await run();
                callback?.({ result: result ?? null, error: null });
            } catch (error) {
                callback?.({ error: error.message });
            }
        });

        // a mode switched on or off in the MindServer page. unlike the setMode command, nothing is said in chat
        this.socket.on('set-mode', (mode_name, on, callback) => {
            const modes = this.agent?.bot?.modes;
            if (!modes?.exists?.(mode_name)) return callback?.({ error: `Mode ${mode_name} does not exist.` });
            modes.setOn(mode_name, !!on);
            callback?.({ modes: listModes(modes) });
        });

        // a view frame requested by an older/newer MindServer; CE keeps its browser viewer iframe and does not
        // render live frames, so say so rather than failing.
        this.socket.on('get-view-frame', (callback) => {
            callback?.({ status: 'view frames are not enabled; set render_bot_view to use the browser viewer' });
        });
    }

    _commandResult(result) {
        if (typeof result === 'string') return result;
        if (result === undefined || result === null) return null;
        if (typeof result === 'object') {
            if (typeof result.message === 'string' && result.message) return result.message;
            if (typeof result.error === 'string' && result.error) return result.error;
            if (typeof result.text === 'string' && result.text) return result.text;
            return JSON.stringify(result);
        }
        return String(result);
    }

    _commandSpec() {
        if (!this.commands) return [];
        const agent = this.agent;
        const codeTools = new Set(['newAction', 'executeCode', 'generateAugment']);
        const unblockable = new Set(['stop', 'stats', 'inventory', 'goal']);
        const blocked = new Set((agent?.blocked_actions || agentSettings.blocked_actions || [])
            .map(name => String(name).replace(/^!/, '')));
        return this.commands.getCommands()
            .filter(command => {
                const name = command.name.replace(/^!/, '');
                if (this.commands.isCommandHidden(agent, command.name)) return false;
                if (codeTools.has(name) && !agentSettings.allow_insecure_coding) return false;
                if (!unblockable.has(name) && blocked.has(name)) return false;
                return true;
            })
            .map(command => ({
                name: command.name.replace(/^!/, ''),
                description: command.description,
                action: this.commands.isAction(command.name),
                params: Object.entries(command.params || {}).map(([name, param]) => ({
                    name,
                    type: param.type,
                    description: param.description,
                    optional: !!param.optional,
                    ...(param.default !== undefined && { default: param.default }),
                    ...(param.domain && { domain: param.domain }),
                })),
            }));
    }

    setAgent(agent) {
        this.agent = agent;
    }

    getAgents() {
        return this.agents;
    }

    getNumOtherAgents() {
        return this.agents.length - 1;
    }

    login() {
        this.socket.emit('login-agent', this.agent.name);
    }

    /** Tells the MindServer how the agent's modes stand, after the agent changed one itself, so that it is kept. */
    reportModes(modes) {
        if (!Array.isArray(modes)) return;
        this.socket?.emit('modes-changed', modes.filter(mode => typeof mode?.name === 'string')
            .map(mode => ({ name: mode.name, on: !!mode.on })));
    }

    getSocket() {
        return this.socket;
    }
}

function listModes(modes) {
    if (!modes) return [];
    const descriptions = {};
    if (typeof modes.getDocs === 'function') {
        for (const line of String(modes.getDocs()).split('\n')) {
            const match = line.match(/^- (\S+)\((?:ON|OFF)\): (.*)$/);
            if (match) descriptions[match[1]] = match[2];
        }
    }
    const json = typeof modes.getJson === 'function' ? modes.getJson() : {};
    return Object.entries(json).map(([name, on]) => ({ name, description: descriptions[name] ?? '', on: !!on }));
}

// Create and export a singleton instance
export const serverProxy = new MindServerProxy();

// for chatting with other bots
export function sendBotChatToServer(agentName, json) {
    serverProxy.getSocket().emit('chat-message', agentName, json);
}

// for sending general output to server for display
export function sendOutputToServer(agentName, message) {
    serverProxy.getSocket().emit('bot-output', agentName, message);
}
