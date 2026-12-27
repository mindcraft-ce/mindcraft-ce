import { io } from 'socket.io-client';
import { setSettings } from './settings.js';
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
        const [{ default: convoManager }, { getFullState }, commands, tools, page] = await Promise.all([
            import('./conversation.js'),
            import('./library/full_state.js'),
            import('./commands/index.js'),
            import('./commands/tool_registry.js'),
            import('./page/points.js'),
        ]);
        this.convoManager = convoManager;
        this.getFullState = getFullState;
        this.commands = commands;
        this.tools = tools;
        this.page = page;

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

        // settings changed on the page, to be taken up without a restart (live_settings.js): all of them as they are to
        // be, and the names of those that changed. Answered once they are, or with why they can't be. An agent that is
        // leaving doesn't answer: the MindServer keeps them for its next start
        this.socket.on('apply-settings', async (settings, changed, callback) => {
            try {
                const live = this.agent?.liveSettings;
                if (!live?.ready) throw new Error(`${this.name} is still starting. Try again in a moment.`);
                await live.apply(settings, changed);
                callback?.({ success: true });
            } catch (error) {
                if (!this.agent?._exiting) callback?.({ success: false, error: error.message });
            }
        });

        // whoever asked for a change has thought better of it. One that is waiting is then answered as turned down
        this.socket.on('call-off-settings', () => this.agent?.liveSettings?.callOff());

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

        // a request of the page's that a module answers (PAGE_REQUESTS, src/agent/page/points.js)
        this.socket.on('ask-bot', async (name, args, callback) => { callback?.(await this.page.answerPage(this.agent, name, args)); });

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
                // Keep the history entry command-shaped so $CODE_DOCS extracts this task's prompt instead of
                // searching past it to an older command.
                const message = name === 'newAction' && typeof params.prompt === 'string'
                    ? `!newAction(${JSON.stringify(params.prompt)})` : null;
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
        const agent = this.agent;
        // The page must offer exactly what execution accepts: getToolDefinitions already applies per-agent
        // hidden/blocked/coding/vision/building switches, and executeTool resolves the same available list.
        if (typeof this.tools?.getToolDefinitions !== 'function') return [];
        const definitions = this.tools.getToolDefinitions(agent) || [];
        const legacy = new Map();
        // The agent's own list: what its modules added is on the page too.
        for (const command of this.commands?.getCommands?.(agent) || []) {
            const name = String(command?.name ?? '').replace(/^!/, '');
            if (name) legacy.set(name, command);
        }
        return definitions.map(definition => {
            const fn = definition?.function || {};
            const name = String(fn.name ?? '').replace(/^!/, '').trim();
            const schema = fn.parameters && typeof fn.parameters === 'object' ? fn.parameters : {};
            const properties = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
            const required = new Set(Array.isArray(schema.required) ? schema.required : []);
            const command = legacy.get(name);
            const action = typeof this.tools.isToolAction === 'function'
                ? this.tools.isToolAction(agent, name)
                : !!command && !!this.commands?.isAction?.(command.name ?? `!${name}`, agent);
            const params = Object.entries(properties).map(([paramName, property]) => {
                const prop = property && typeof property === 'object' ? property : {};
                const original = command?.params?.[paramName] || {};
                const type = prop.type ?? original.type ?? 'string';
                const item = {
                    name: paramName,
                    type,
                    description: prop.description ?? original.description ?? '',
                    optional: !required.has(paramName),
                };
                if (prop.format !== undefined) item.format = prop.format;
                if (original.default !== undefined) item.default = original.default;
                else if (prop.default !== undefined) item.default = prop.default;
                if (original.domain !== undefined) item.domain = original.domain;
                if (original.accepts !== undefined) item.accepts = original.accepts;
                if (Array.isArray(prop.enum)) item.enum = prop.enum;
                if (prop.items !== undefined) item.items = prop.items;
                if (prop.additionalProperties !== undefined) item.additionalProperties = prop.additionalProperties;
                return item;
            });
            return {
                name,
                description: fn.description ?? command?.description ?? '',
                action,
                params,
            };
        }).filter(item => item.name);
    }

    setAgent(agent) {
        this.agent = agent;
    }

    getAgents() {
        return this.agents;
    }

    getNumOtherAgents() {
        return this.agents.filter(a => a.in_game && a.name !== this.agent?.name).length;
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

    /** Tells the MindServer whether the optional browser viewer started, so the page does not load a dead iframe. */
    reportViewerStatus(status = {}) {
        this.socket?.emit('viewer-status', {
            available: status.available !== false,
            error: typeof status.error === 'string' ? status.error : null,
        });
    }

    /** Tells the MindServer one line of the bot's live log (src/agent/live_log/), new or changed. */
    tellLog(line) {
        this.socket?.emit('bot-log', line);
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

// for chatting with other bots; with no MindServer there is no other bot to hear it
export function sendBotChatToServer(agentName, json) {
    serverProxy.getSocket()?.emit('chat-message', agentName, json);
}

// for sending general output to server for display
export function sendOutputToServer(agentName, message) {
    serverProxy.getSocket().emit('bot-output', agentName, message);
}
