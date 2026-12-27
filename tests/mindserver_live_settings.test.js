// A change of settings on the page, for an agent that is running: taken up as it plays where that can be, with a restart
// where it can't, and the two told apart.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { once } from 'node:events';
import { io as connect } from 'socket.io-client';
import * as mindserver from '../src/mindcraft/mindserver.js';
import { serverProxy } from '../src/agent/mindserver_proxy.js';
import { tempDir } from './helpers/temp_dir.js';

for (const method of ['log', 'warn', 'error']) console[method] = () => {};
delete process.env.MINDCRAFT_CONTROL_TOKEN;
delete process.env.MINDCRAFT_BIND_HOST;

const calls = [];
const root = tempDir('mindserver-live-');
const server = mindserver.createMindServer(false, 0, {
    bots_dir: path.join(root, 'bots'), sessions_dir: path.join(root, 'sessions'),
    agent_control: {
        getAgentProcess() {}, stopAgent() {}, startAgent() {}, destroyAgentAndWait: async () => {},
        setRestartMessage: (name, message) => calls.push(['message', message]),
        findAgentServer: name => { calls.push(['find', name]); mindserver.setAgentServer(name, mindserver.getAgentSettings(name), { port: 25565, minecraft_version: '26.1.2' }); },
    },
});
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}`;
const open = async auth => {
    const socket = connect(url, { transports: ['websocket'], reconnection: false, auth });
    await once(socket, 'connect');
    return socket;
};
const asking = socket => (event, ...args) => new Promise(resolve => socket.emit(event, ...args, resolve));
const page = await open({});
const ask = asking(page);
let status = [];
page.on('agents-status', agents => { status = agents; });
const statusOf = async name => { await new Promise(resolve => setTimeout(resolve, 20)); return status.find(agent => agent.name === name); };
after(async () => { page.close(); await mindserver.closeMindServer(); });

let count = 0;
/** An agent whose process is this test: what it is asked goes into `heard`, and `answer` is what it says to a change. */
async function running(more = {}) {
    const name = `Live${++count}`;
    const settings = { host: 'here', port: 25565, minecraft_version: '26.1.2', auth: 'offline', max_messages: 15, render_bot_view: true, ...more, profile: { name, model: 'one', ...more.profile } };
    mindserver.registerAgent(settings, 3000 + count, `token-${name}`, { port: 25565, minecraft_version: '26.1.2' });
    const agent = { name, heard: [], answer: () => ({ success: true }) };
    agent.join = async () => {
        agent.socket = await open({ agentToken: `token-${name}` });
        agent.socket.on('apply-settings', (next, changed, callback) => { agent.heard.push({ next, changed }); const res = agent.answer(); if (res) callback(res); });
        agent.socket.on('restart-agent', () => agent.heard.push('restart'));
        agent.settings = (await asking(agent.socket)('get-settings', name)).settings;
        agent.socket.emit('login-agent', name);
        await new Promise(resolve => setTimeout(resolve, 20));
    };
    agent.change = (changes, options = {}) => ask('set-agent-settings', name, { ...structuredClone(mindserver.getAgentSettings(name)), ...changes }, options);
    /** The same from the page's dialog: opened now, every setting it shows sent back with these changed. */
    agent.fromPage = async (changes, options = {}) => {
        const { settings, entered } = await ask('get-settings', name);
        const { modes: _, ...profile } = settings.profile;
        return () => ask('set-agent-settings', name, { ...settings, ...entered, profile, ...changes }, options);
    };
    agent.held = () => mindserver.getAgentSettings(name);
    await agent.join();
    calls.length = 0;
    return agent;
}

test('a change a running agent can take up is handed to it, and it plays on', async () => {
    const agent = await running();
    assert.deepEqual(await agent.change({ max_messages: 30, profile: { ...agent.held().profile, model: 'two' } }), { success: true });
    assert.equal(agent.heard.length, 1);
    const [{ next, changed }] = agent.heard;
    assert.deepEqual(changed, ['max_messages', 'model']);
    assert.equal(next.max_messages, 30);
    assert.equal(next.profile.model, 'two');
    assert.equal(next.minecraft_version, '26.1.2', 'it is handed what it connects with, as at its start');
    assert.equal(agent.held().max_messages, 30);
    assert.deepEqual(calls, []);
    assert.deepEqual((await statusOf(agent.name)).restart_for, []);
});

test('a change the agent turns down is not kept, and the page is told why', async () => {
    const agent = await running();
    agent.answer = () => ({ success: false, error: 'Invalid usage_budget.usd_per_day' });
    const res = await agent.change({ usage_budget: { usd_per_day: -1 } });
    assert.deepEqual(res, { success: false, error: 'Invalid usage_budget.usd_per_day' });
    assert.equal(agent.held().usage_budget, undefined);
});

test('a change that needs a restart restarts the agent, once its server is found', async () => {
    const agent = await running();
    assert.deepEqual(await agent.change({ host: 'there', max_messages: 30, init_message: 'Hi' }), { success: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(agent.heard, ['restart']);
    assert.deepEqual(calls, [['find', agent.name], ['message', 'Hi']]);
});

test('put off, the restart waits: the rest is taken up now, and the page is told what waits', async () => {
    const agent = await running();
    assert.deepEqual(await agent.change({ host: 'there', max_messages: 30 }, { restart: false }), { success: true });
    assert.deepEqual(agent.heard.map(({ next, changed }) => [next.host, changed]), [['here', ['max_messages']]]);
    assert.equal(agent.held().host, 'there');
    assert.deepEqual((await statusOf(agent.name)).restart_for, ['host']);

    // A later change of something else does not bring the restart on.
    await agent.change({ max_messages: 31 });
    assert.deepEqual(agent.heard.at(-1).changed, ['max_messages']);
    assert.equal(agent.heard.at(-1).next.host, 'here');

    // The restart button looks for the server that was put off, and the process that comes back has it.
    calls.length = 0;
    assert.equal((await ask('restart-agent', agent.name)).success, true);
    assert.deepEqual(calls, [['find', agent.name]]);
    agent.socket.close();
    await agent.join();
    assert.equal(agent.settings.host, 'there');
    assert.deepEqual((await statusOf(agent.name)).restart_for, []);
});

test('what was put off and then put back needs no restart', async () => {
    const agent = await running();
    await agent.change({ host: 'there' }, { restart: false });
    assert.deepEqual(await agent.change({ host: 'here' }), { success: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(agent.heard, []);
    assert.deepEqual((await statusOf(agent.name)).restart_for, []);
});

test('what only a start reads is kept for it, and nothing is asked of the agent', async () => {
    const agent = await running();
    assert.deepEqual(await agent.change({ init_message: 'Hi', spawn_timeout: 60 }), { success: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(agent.heard, []);
    assert.equal(agent.held().init_message, 'Hi');
});

test('the view the page has switched off stays off, unless its setting is what changed', async () => {
    const agent = await running();
    await ask('set-view', agent.name, false);
    await agent.change({ max_messages: 30 });
    assert.equal((await statusOf(agent.name)).view_on, false);
    await agent.change({ render_bot_view: false });
    await agent.change({ render_bot_view: true });
    assert.equal((await statusOf(agent.name)).view_on, true);
});

test('modes the form says nothing of are the ones the agent has now', async () => {
    const agent = await running({ profile: { modes: { hunting: true } } });
    agent.socket.emit('modes-changed', [{ name: 'hunting', on: false }]);
    await new Promise(resolve => setTimeout(resolve, 20));
    const { modes: _, ...profile } = agent.held().profile;
    await agent.change({ max_messages: 30, profile });
    assert.deepEqual(agent.heard[0].changed, ['max_messages']);
    assert.deepEqual(agent.held().profile.modes, { hunting: false });
});

test('an agent that goes before it has answered gets the change at its next start', async () => {
    const agent = await running();
    agent.answer = () => null;
    const changing = agent.change({ max_messages: 30 });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(agent.held().max_messages, 15, 'not kept until it is taken up');
    agent.socket.close();
    assert.deepEqual(await changing, { success: true });
    assert.equal(agent.held().max_messages, 30);
});

/** An agent that is in the middle of something: a change sent to it waits until `finish()`. */
async function busy(more) {
    const agent = await running(more);
    agent.answer = () => null;
    agent.socket.off('apply-settings');
    agent.socket.on('apply-settings', (next, changed, callback) => { agent.heard.push({ next, changed }); agent.finish = (answer = { success: true }) => callback(answer); });
    return agent;
}
const later = () => new Promise(resolve => setTimeout(resolve, 20));

test('a mode the bot switches while a change waits stays as the bot has it', async () => {
    const agent = await busy({ profile: { modes: { hunting: true } } });
    const changing = agent.change({ live_log: false });
    await later();
    agent.socket.emit('modes-changed', [{ name: 'hunting', on: false }]);
    await later();
    agent.finish();
    assert.deepEqual(await changing, { success: true });
    assert.deepEqual(agent.held().profile.modes, { hunting: false });
    assert.equal(agent.held().live_log, false);
});

test('one change at a time: a second is turned down while the first waits, unless it restarts the agent', async () => {
    const agent = await busy();
    const first = agent.change({ live_log: false });
    await later();
    assert.match((await agent.change({ max_messages: 30 })).error, /still taking up an earlier change/);
    const restart = await agent.fromPage({ max_messages: 31 }, { restart: true });
    assert.deepEqual(await restart(), { success: true });
    agent.socket.close();
    assert.deepEqual(await first, { success: true });
    assert.deepEqual([agent.held().max_messages, agent.held().live_log], [31, false], 'it restarts with both');
    await agent.join();
    assert.deepEqual(await Promise.race([agent.change({ max_messages: 32 }), later().then(() => 'waits as the first did')]), 'waits as the first did');
    agent.socket.close();
});

test('a change that waits is called off from the page, and nothing of it is kept', async () => {
    const agent = await busy();
    agent.socket.on('call-off-settings', () => agent.finish({ success: false, error: 'Called off.' }));
    const waiting = agent.change({ live_log: false });
    await later();
    page.emit('call-off-agent-settings', agent.name);
    assert.deepEqual(await waiting, { success: false, error: 'Called off.' });
    assert.notEqual(agent.held().live_log, false);
    let asked = 0;
    agent.socket.on('call-off-settings', () => { asked++; });
    page.emit('call-off-agent-settings', agent.name);
    page.emit('call-off-agent-settings', 'nobody');
    await later();
    assert.equal(asked, 0, 'with nothing waiting there is nothing to call off');
    agent.socket.close();
});

test('a dialog opened while a change waits shows it, and does not undo it later', async () => {
    const agent = await busy();
    const first = agent.change({ live_log: false });
    await later();
    assert.equal((await ask('get-settings', agent.name)).settings.live_log, false);
    const apply = await agent.fromPage({ max_messages: 30 });
    agent.finish();
    await first;
    const second = apply();
    await later();
    assert.deepEqual(agent.heard.at(-1).changed, ['max_messages']);
    agent.finish();
    await second;
    assert.deepEqual([agent.held().live_log, agent.held().max_messages], [false, 30]);
});

test('a waiting change the agent turns down is no longer shown', async () => {
    const agent = await busy();
    agent.socket.off('apply-settings');
    let refuse;
    agent.socket.on('apply-settings', (_next, _changed, callback) => { refuse = () => callback({ success: false, error: 'no' }); });
    const first = agent.change({ live_log: false });
    await later();
    refuse();
    assert.equal((await first).error, 'no');
    assert.notEqual((await ask('get-settings', agent.name)).settings.live_log, false);
});

test('whoever asked for a change is told when a later one took its place', async () => {
    const agent = await busy();
    const first = agent.change({ live_log: false });
    await later();
    assert.deepEqual(await agent.change({ live_log: true }, { restart: true }), { success: true });
    agent.socket.close();
    assert.match((await first).error, /a later change took its place/);
});

test('a first message changed as the agent plays is what its next start says', async () => {
    const agent = await running({ init_message: 'Hello' });
    await agent.change({ init_message: 'Build a house' });
    assert.deepEqual(calls, [['message', 'Build a house']]);
    calls.length = 0;
    await agent.change({ init_message: '  ', host: 'there' }, { restart: false });
    assert.deepEqual(calls, [['message', null]], 'an emptied one has it start without a word');
    calls.length = 0;
    await agent.change({ max_messages: 30 });
    assert.deepEqual(calls, []);
});

test('while a change of server waits for a restart, the agent is known by the one it plays on', async () => {
    const agent = await running({ port: -1 });
    await agent.change({ host: 'there' }, { restart: false });
    const shown = await statusOf(agent.name);
    assert.deepEqual([shown.host, shown.port, shown.minecraft_version], ['here', 25565, '26.1.2']);
    await agent.change({ max_messages: 30 });
    assert.deepEqual([agent.heard.at(-1).next.host, agent.heard.at(-1).next.port], ['here', 25565]);
    assert.equal(mindserver.serverIsUnknown(agent.name), true, 'the new one is still to be looked for');
    await agent.change({ host: 'here' });
    assert.equal(mindserver.serverIsUnknown(agent.name), false, 'put back, it is the one that was found');
    assert.equal((await ask('get-settings', agent.name)).entered.port, -1, 'a form shows it as it was set');
});

test('the agent\'s process takes a change up through its live settings, and answers how it went', async () => {
    const handlers = {};
    serverProxy.socket = { on: (event, fn) => { handlers[event] = fn; }, emit() {} };
    serverProxy.name = 'Andy';
    serverProxy._registerSocketHandlers();
    const answer = (...args) => new Promise(resolve => handlers['apply-settings'](...args, resolve));
    const asked = [];
    serverProxy.agent = null;
    assert.match((await answer({}, ['max_messages'])).error, /Andy is still starting/);
    serverProxy.agent = { liveSettings: { ready: false } };
    assert.match((await answer({}, ['max_messages'])).error, /Andy is still starting/);
    serverProxy.agent = { liveSettings: { ready: true, apply: (...args) => { asked.push(args); return Promise.resolve(); } } };
    assert.deepEqual(await answer({ max_messages: 3 }, ['max_messages']), { success: true });
    assert.deepEqual(asked, [[{ max_messages: 3 }, ['max_messages']]]);
    serverProxy.agent.liveSettings.apply = () => Promise.reject(new Error('no such rule'));
    assert.deepEqual(await answer({}, ['fair_play']), { success: false, error: 'no such rule' });
});
