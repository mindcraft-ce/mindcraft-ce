// Bots that talk to each other, for tests: each agent runs in a thread of its own, since an agent process holds one
// agent, and this file carries their messages between them as the MindServer does. The agents are the real ones
// (messages, tools, commands, conversations, self-prompting) with a bot that stands still and replies written
// down beforehand in place of a model. Their clocks are the test's: nothing waits in real time.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { EventEmitter } from 'node:events';
import { mock } from 'node:test';
import { startTickPhase } from '../../src/utils/tick.js';

/** A tool call as a model writes one. */
export const call = (name, args = {}) => ({ id: `${name}-call`, name, arguments: args });

// Threads that are free. Loading the agent's code takes a second or so, so a thread goes on to the next test.
const idle = [];

/** A thread to run one agent in. `ask(op, ...args)` has it do something and resolves once it has settled. */
function takeThread() {
    const free = idle.pop();
    if (free) { free.worker.ref(); return free; }
    const worker = new Worker(new URL(import.meta.url), { workerData: { talkingAgent: true } });
    const waiting = new Map();
    let asked = 0;
    const thread = {
        worker,
        onSent: null, // called with what the agent sent, [to, message] each, before `ask` resolves
        ask: (op, ...args) => new Promise((resolve, reject) => {
            waiting.set(++asked, { resolve, reject });
            worker.postMessage({ id: asked, op, args });
        }),
    };
    worker.on('message', async ({ id, result, sent, error }) => {
        const { resolve, reject } = waiting.get(id);
        waiting.delete(id);
        await thread.onSent?.(sent);
        if (error) reject(new Error(error));
        else resolve(result);
    });
    worker.on('error', error => { for (const { reject } of waiting.values()) reject(error); });
    return thread;
}

/**
 * Starts agents that can talk to each other.
 * @param {object} t - the test.
 * @param {Object<string, object>} agents - by name: `mode`, "native" (native tools, the default), "text" (text
 *   commands) or "brain"; `replies`, what the model answers in turn, each a text or { text, calls }; `settings`,
 *   laid over the repo's; `save`, what a restarted agent has kept ({ last_sender }).
 * @returns {Promise<object>} by name an agent to `tell(from, message)`, `hear(from, message)` as from another bot,
 *   `run(command, ...args)` as if it was typed, `keepBusy(action)` or `keepBusy(null)`, `state()` and
 *   `stop()` (its process ends); and `pass(ms, step)`, which lets that much time go by for all of them, a step
 *   (100 ms) at a time; `start(name, options)`; and `messages`, all that was sent: { from, to, message, start, end }.
 */
export async function startTalk(t, agents) {
    const talk = { messages: [], agents: {} };
    const running = () => Object.values(talk.agents).filter(agent => agent.running);
    const tellStatus = async () => {
        const status = Object.entries(talk.agents).map(([name, agent]) => ({ name, in_game: agent.running }));
        for (const agent of running()) await agent.ask('status', status);
    };
    const load = async (name, options) => {
        const thread = takeThread();
        thread.onSent = async sent => {
            for (const [to, message] of sent) {
                talk.messages.push({ from: name, to, ...message });
                // As the MindServer does: a message to an agent whose process is gone is dropped.
                if (talk.agents[to]?.running) await talk.agents[to].hear(name, message);
            }
        };
        const { ask } = thread;
        const free = () => { thread.onSent = null; thread.worker.unref(); idle.push(thread); };
        const agent = {
            running: true, ask,
            tell: (from, message) => ask('tell', from, message),
            hear: (from, message) => ask('hear', from, message),
            run: (command, ...args) => ask('run', command, args),
            keepBusy: action => ask('busy', action),
            state: () => ask('state'),
            async stop() {
                agent.running = false;
                await ask('end');
                free();
                await tellStatus();
            },
        };
        t.after(async () => { if (agent.running) { agent.running = false; await ask('end'); free(); } });
        await ask('load', { name, ...options });
        return agent;
    };
    const join = async (name, agent) => {
        talk.agents[name] = talk[name] = agent;
        await tellStatus();
        await agent.ask('spawn');
    };
    talk.start = async (name, options = {}) => join(name, await load(name, options));
    talk.pass = async (ms, step = 100) => {
        for (let gone = 0; gone < ms; gone += step) for (const agent of running()) await agent.ask('tick', step);
    };
    const loaded = await Promise.all(Object.entries(agents).map(async ([name, options]) => [name, await load(name, options)]));
    for (const [name, agent] of loaded) await join(name, agent);
    return talk;
}

if (!isMainThread && workerData?.talkingAgent) await runThread();

async function runThread() {
    for (const level of ['log', 'warn', 'error']) console[level] = () => {};
    const [{ setSettings }, { default: rootSettings }, { Agent }, { AgentSystem }, { SelfPrompter }, { default: convoManager }, { serverProxy }, { executeCommand }, { startModules, MODULES }] = await Promise.all([
        import('../../src/agent/settings.js'), import('../../settings.js'), import('../../src/agent/agent.js'), import('../../src/agent/agents/system.js'),
        import('../../src/agent/self_prompter.js'), import('../../src/agent/conversation.js'), import('../../src/agent/mindserver_proxy.js'), import('../../src/agent/commands/index.js'), import('../../src/agent/modules.js'),
    ]);
    const sent = [];
    let ops = {};
    // Makes the thread's agent afresh, with a clock of its own.
    const load = ({ name, mode = 'native', replies = [], settings = {}, save = null }) => {
        mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
        setSettings({ ...rootSettings, language: 'en', only_chat_with: [], listen_cooldown: 0, chat_ingame: false, speak: false,
            max_commands: 5, agent_max_steps: 6, tool_narration: 'none', brain_check_in_seconds: 0, ...settings });

        const calls = [], history = [], said = [];
        serverProxy.socket = { emit: (event, ...args) => {
            if (event === 'chat-message') sent.push(args);
            if (event === 'bot-output') said.push(args[1]);
        } };
        // One reply, whoever asks; `calls` keeps who asked and what the last thing said to it was.
        const answer = (role, messages) => {
            calls.push({ role, about: String(messages?.at(-1)?.content ?? '') });
            const reply = replies.shift();
            if (reply === undefined) return Promise.reject(new Error('no reply is left'));
            return Promise.resolve(typeof reply === 'string' ? { text: reply, calls: [] } : { text: '', calls: [], ...reply });
        };
        const native = async (role, messages) => { const { text, calls: tools } = await answer(role, messages); return [text, tools]; };

        const agent = new Agent();
        Object.assign(agent, {
            name, shut_up: false, last_sender: null, blocked_actions: [],
            actions: { executing: false, waitingToStart: false, currentActionLabel: '', stop: () => Promise.resolve(), cancelResume() {}, resumeAction() {} },
            history: {
                add: (source, content) => { history.push(`${source}: ${content}`); return Promise.resolve(); },
                save: () => Promise.resolve(),
                getHistory: () => history.map(content => ({ role: 'user', content })),
            },
            prompter: {
                use_tools: mode !== 'text', use_brain: mode === 'brain', profile: { use_rp_agent: false, tool_narration: 'none' },
                promptConvo: async messages => (await answer('conversation', messages)).text,
                promptTools: messages => native('conversation', messages),
                handleRequest: (role, messages) => native(role, messages),
                requestTools: messages => native('task', messages),
                promptShouldRespondToBot: message => { calls.push({ role: 'should respond', about: message }); return Promise.resolve(false); },
            },
            bot: Object.assign(new EventEmitter(), {
                modes: { behavior_log: '', flushBehaviorLog: () => '', unPauseAll() {} },
                autoEat: { setOpts() {}, enableAuto() {}, eat: () => Promise.resolve(true) },
                pathfinder: { stop() {}, setGoal() {} }, clearControlStates() {},
                inventory: { items: () => [] }, game: { dimension: 'overworld' }, entity: { position: { x: 0, y: 64, z: 0 } }, entities: {}, food: 20, output: '',
            }),
        });
        startTickPhase(agent.bot, 'late'); // as initBot does: the tick reflexes run from it
        agent.self_prompter = new SelfPrompter(agent);
        convoManager.initAgent(agent);
        if (mode !== 'text') agent.agentSystem = new AgentSystem(agent);
        startModules(agent, MODULES);

        // What a player says is handled while time goes by: a test that waited for the answer would hold the clock.
        const detached = work => { Promise.resolve(work).catch(error => { calls.push({ role: 'error', about: error.message }); }); };
        ops = {
            spawn: () => detached(agent._setupEventHandlers(save, null, 'started')),
            status: agents => convoManager.updateAgents(agents),
            tick: ms => mock.timers.tick(ms),
            tell: (from, message) => detached(agent.receiveMessage(from, message)),
            hear: (from, json) => detached(convoManager.receiveFromBot(from, json)),
            run: (command, args) => executeCommand(agent, `${command}(${args.map(arg => JSON.stringify(arg)).join(', ')})`),
            busy: action => Object.assign(agent.actions, { executing: !!action, currentActionLabel: action || '' }),
            state: () => ({
                talkingTo: Object.keys(convoManager.convos).filter(other => convoManager.inConversation(other)),
                calls, history, said, brain: agent.agentSystem?.brain.message_history.map(m => String(m.content)) ?? [],
            }),
        };
    };
    const end = () => {
        for (const convo of Object.values(convoManager.convos)) convo.clearTimer();
        convoManager._stopMonitor();
        Object.assign(convoManager, { convos: {}, activeConversation: null });
        mock.timers.reset();
        sent.length = 0;
        ops = {};
    };

    const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
    parentPort.on('message', async ({ id, op, args }) => {
        let result, error;
        try {
            result = await (op === 'load' ? load : op === 'end' ? end : ops[op])(...args);
            await settle();
            if (op === 'state') result = structuredClone(result);
            else if (typeof result !== 'string') result = undefined;
        } catch (failure) { error = failure.stack; }
        parentPort.postMessage({ id, result, error, sent: sent.splice(0) });
    });
}
