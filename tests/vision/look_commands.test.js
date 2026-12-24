// What a look command answers, to a text command and to a native tool call, on the real action runner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ActionManager } from '../../src/agent/action_manager.js';
import { executeCommand } from '../../src/agent/commands/index.js';
import { executeTool } from '../../src/agent/commands/tool_registry.js';
import { setSettings } from '../../src/agent/settings.js';
import { asToolResult } from '../../src/agent/tool_result.js';
import { VisionInterpreter } from '../../src/agent/vision/vision_interpreter.js';
import { withVision } from '../helpers/vision.js';

const settle = () => new Promise(resolve => setImmediate(resolve));

/** An agent with vision and the real action runner, whose interpreter is made by `interpreter(agent)`. */
function lookingAgent(t, interpreter) {
    for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {});
    t.after(() => setSettings({}));
    setSettings({ allow_vision: true, native_vision: false, fair_play: 'off' });
    const bot = Object.assign(new EventEmitter(), {
        output: '', entity: { position: { x: 0, y: 64, z: 0 } }, lookAt: () => Promise.resolve(),
    });
    const agent = {
        name: 'Andy', bot, blocked_actions: [], clearBotLogs() {}, requestInterrupt() {},
        prompter: { profile: {}, vision_model: { sendVisionRequest: () => Promise.resolve('a tree') } },
    };
    agent.actions = new ActionManager(agent);
    return withVision(agent, interpreter(agent));
}

test('a look command says that the camera is unavailable, and why', async t => {
    const agent = lookingAgent(t, agent => Object.assign(Object.create(VisionInterpreter.prototype),
        { agent, fp: 'shots/', cameraError: new Error('no display') }));
    assert.equal(await executeCommand(agent, '!lookAtPosition(1, 2, 3)'), 'Camera unavailable: no display');
    const called = asToolResult(await executeTool(agent, 'lookAtPosition', { x: 1, y: 2, z: 3 }));
    assert.equal(called.status, 'failed', 'and a native tool call is told that it failed');
    assert.equal(called.text, 'Camera unavailable: no display');
});

test('a look command that works answers with what was seen, a tool call too', async t => {
    const agent = lookingAgent(t, () => ({
        lookAtPosition: (x, y, z) => Promise.resolve(`Looking at ${x}, ${y}, ${z}`),
        lookAtPlayer: (name, direction) => Promise.resolve(`Looking ${direction} ${name}`),
    }));
    assert.equal(await executeCommand(agent, '!lookAtPosition(1, 2, 3)'), 'Looking at 1, 2, 3');
    const called = asToolResult(await executeTool(agent, 'lookAtPlayer', { player_name: 'Steve', direction: 'at' }));
    assert.deepEqual([called.status, called.text], ['ok', 'Looking at Steve']);
    const refused = asToolResult(await executeTool(agent, 'lookAtPlayer', { player_name: 'Steve', direction: 'around' }));
    assert.match(refused.text, /Invalid direction/);
});

test('a look that is stopped says nothing, as for any action', async t => {
    const agent = lookingAgent(t, () => ({ lookAtPosition: () => new Promise(() => {}) }));
    const looking = executeCommand(agent, '!lookAtPosition(1, 2, 3)');
    while (!agent.actions.executing) await settle();
    await agent.actions.stop();
    assert.equal(await looking, undefined);
});
