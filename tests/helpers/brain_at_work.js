// An agent whose models say what a test has written down, for tests of what stands round their work: the real agent
// system, Task loop and text command loop, with a bot that does nothing.
import { EventEmitter } from 'node:events';
import { Agent } from '../../src/agent/agent.js';
import { AgentSystem } from '../../src/agent/agents/system.js';
import { serverProxy } from '../../src/agent/mindserver_proxy.js';
import { setSettings } from '../../src/agent/settings.js';
import { callModel } from '../../src/models/model_call.js';

/** A tool call as a model writes one. */
export const call = (name, args = {}, id = `${name}-call`) => ({ id, name, arguments: args });

/** Waits until something is so, or gives up after a second, for the check that follows to say what is wrong. */
export async function until(done, ms = 1000) {
    for (const end = Date.now() + ms; !done() && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 2));
}

/**
 * @param {object} t - the test
 * @param {object} [options]
 * @param {'brain'|'native'|'text'} [options.mode]
 * @param {Object<string, any[]>} [options.replies] - what each role (`brain`, `task`, `conversation`) answers, in
 *   turn: `[text, calls]`, or the text for a text model. An Error is thrown. With none left, the Brain waits, the
 *   Task is done, and a conversation says "Done."
 * @returns {{agent: object, said: string[], turns: object[], asked: object[]}}
 */
export function agentAtWork(t, { mode = 'brain', replies = {}, settings = {} } = {}) {
    t.after(() => setSettings({}));
    setSettings({ agent_max_steps: 8, agent_max_tool_calls: 10, max_messages: 100, tool_narration: 'none', language: 'en', only_chat_with: [],
        chat_ingame: true, speak: false, max_commands: 5, listen_cooldown: 0, show_command_syntax: 'none', ...settings });
    t.mock.method(serverProxy, 'getSocket', () => ({ emit() {} }));
    const said = [], turns = [], asked = [];
    const last = { brain: ['', [call('wait')]], task: ['', [call('taskDone', { summary: 'done' })]], conversation: mode === 'text' ? 'Done.' : ['Done.', []] };
    const agent = new Agent();
    const answer = async (role, messages) => {
        asked.push({ role, messages: [...messages] });
        const reply = (replies[role] ?? []).shift() ?? last[role];
        return await callModel(agent, { role, kind: 'tools', messages }, () => {
            if (reply instanceof Error) throw reply;
            return Promise.resolve(reply);
        });
    };
    Object.assign(agent, {
        name: 'Andy', shut_up: false, blocked_actions: [],
        bot: Object.assign(new EventEmitter(), {
            entity: { position: { x: 1, y: 64, z: -3 } }, game: { dimension: 'overworld' }, inventory: { items: () => [] },
            supportFeature: () => false, chat: text => said.push(text), clearControlStates() {},
            modes: { behavior_log: '', flushBehaviorLog: () => '', unPauseAll() {} },
        }),
        actions: { cancelResume() {}, stop: async () => {}, currentActionLabel: '', runAction: async (_label, fn) => { await fn(); return { success: true, message: 'ok' }; } },
        history: { add: (name, content) => { turns.push({ role: name === 'system' ? 'system' : 'user', name, content }); return Promise.resolve(); }, save: async () => {}, getHistory: () => [...turns] },
        prompter: { use_brain: mode === 'brain', use_tools: mode !== 'text', profile: { use_rp_agent: false, tool_narration: 'none' },
            handleRequest: (role, messages) => answer(role, messages), selectTaskModel: () => null,
            requestTools: messages => answer('task', messages), promptTools: messages => answer('conversation', messages),
            promptConvo: messages => answer('conversation', messages) },
    });
    if (mode !== 'text') {
        agent.agentSystem = new AgentSystem(agent);
        agent.agentSystem.ready = true;
    }
    return { agent, said, turns, asked };
}
