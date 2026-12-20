import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { serverProxy } from '../src/agent/mindserver_proxy.js';
import * as tools from '../src/agent/commands/tool_registry.js';
import * as commands from '../src/agent/commands/index.js';
import { setSettings } from '../src/agent/settings.js';
import { withVision } from './helpers/vision.js';

async function withProxy(agent, fn) {
    const saved = {
        agent: serverProxy.agent,
        tools: serverProxy.tools,
        commands: serverProxy.commands,
        socket: serverProxy.socket,
    };
    const fakeSocket = new EventEmitter();
    serverProxy.agent = agent;
    serverProxy.tools = tools;
    serverProxy.commands = commands;
    serverProxy.socket = fakeSocket;
    serverProxy._registerSocketHandlers();
    try { return await fn(fakeSocket); }
    finally {
        serverProxy.agent = saved.agent;
        serverProxy.tools = saved.tools;
        serverProxy.commands = saved.commands;
        serverProxy.socket = saved.socket;
    }
}

test('commands panel spec matches the native tool registry, including native-only tools and vision modes', async () => {
    setSettings({
        allow_insecure_coding: true, allow_vision: true, native_vision: true, building_tools: true,
        blocked_actions: [], cartography_enabled: true,
    });
    const agent = withVision({
        prompter: { profile: { native_vision: true, building_tools: true } },
        blocked_actions: [],
        worldMemory: {},
    });
    await withProxy(agent, () => {
        const spec = serverProxy._commandSpec();
        const definitions = tools.getToolDefinitions(agent);
        assert.deepEqual(spec.map(c => c.name), definitions.map(d => d.function.name));
        const names = new Set(spec.map(c => c.name));
        for (const nativeOnly of ['placeBlockAt', 'executeCode', 'generateAugment', 'searchSkills',
            'observePosition', 'observeFrom', 'observePlayer', 'inspectBlock', 'walkToCoordinates']) {
            assert.equal(names.has(nativeOnly), true, nativeOnly);
        }
        // native vision replaces lookAt* in both the registry and the panel
        assert.equal(names.has('lookAtPlayer'), false);
        assert.equal(names.has('lookAtPosition'), false);
        const plan = spec.find(c => c.name === 'getCraftingPlan');
        const quantity = plan.params.find(p => p.name === 'quantity');
        assert.equal(quantity.optional, true);
        assert.equal(quantity.default, 1);
        assert.deepEqual(quantity.domain, [1, Infinity, '[)']);
        const place = spec.find(c => c.name === 'placeBlockAt');
        const properties = place.params.find(p => p.name === 'properties');
        assert.equal(properties.type, 'object');
        assert.equal(properties.optional, true);
        assert.equal(properties.additionalProperties.type, 'string');
    });
});

test('switching off native vision changes lookAt*/observe* in the panel exactly as in the registry', async () => {
    setSettings({ allow_insecure_coding: false, allow_vision: true, native_vision: true, building_tools: false, blocked_actions: [] });
    const agent = withVision({ prompter: { profile: { native_vision: false } }, blocked_actions: [], worldMemory: {} });
    await withProxy(agent, () => {
        const spec = serverProxy._commandSpec();
        const definitions = tools.getToolDefinitions(agent);
        assert.deepEqual(spec.map(c => c.name), definitions.map(d => d.function.name));
        const names = new Set(spec.map(c => c.name));
        assert.equal(names.has('lookAtPlayer'), true);
        assert.equal(names.has('lookAtPosition'), true);
        assert.equal(names.has('observePosition'), false);
        assert.equal(names.has('executeCode'), false);
    });
});

test('run-command passes a command-shaped newAction prompt to the agent', async () => {
    setSettings({ allow_insecure_coding: true, allow_vision: true, native_vision: true, building_tools: true, blocked_actions: [] });
    const calls = [];
    const agent = {
        prompter: { profile: { native_vision: true, building_tools: true } }, blocked_actions: [], worldMemory: {},
        runUserCommand: async (from, name, run, message) => {
            calls.push({ from, name, message });
            return { ok: true };
        },
    };
    await withProxy(agent, async (socket) => {
        const run = socket.listeners('run-command')[0];
        const prompt = 'build a "fence"\nwith oak';
        const result = await new Promise(resolve => run('ADMIN', { name: 'newAction', params: { prompt } }, resolve));
        assert.deepEqual(result, { result: { ok: true }, error: null });
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].from, 'ADMIN');
    assert.equal(calls[0].name, '!newAction');
    assert.equal(calls[0].message, `!newAction(${JSON.stringify('build a "fence"\nwith oak')})`);
});

test('get-commands and run-command validate against the same available list', async () => {
    setSettings({ allow_insecure_coding: false, allow_vision: true, native_vision: true, building_tools: true, blocked_actions: [] });
    const agent = withVision({ prompter: { profile: { native_vision: true, building_tools: true } }, blocked_actions: [], worldMemory: {} });
    await withProxy(agent, async (socket) => {
        const spec = await new Promise(resolve => socket.listeners('get-commands')[0](resolve));
        assert.deepEqual(spec.map(c => c.name), tools.getToolDefinitions(agent).map(d => d.function.name));
        const run = socket.listeners('run-command')[0];
        for (const command of [
            { name: 'executeCode', params: { task: 'write code' } },
            { name: 'lookAtPlayer', params: { player_name: 'a', direction: 'at' } },
            { name: 'notACommand', params: {} },
            { name: 'constructor', params: {} },
        ]) {
            const result = await new Promise(resolve => run('ADMIN', command, resolve));
            assert.match(result.error, /not an available command/);
        }
    });
});
