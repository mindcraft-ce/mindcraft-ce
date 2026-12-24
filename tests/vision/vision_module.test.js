// Vision as a module (src/agent/vision/): which agents have a camera, when it is made, and that the look
// commands come and go with it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { kernelOf, runAlone } from '../../src/agent/framework/index.js';
import { executeCommand, getCommand, getCommandDocs, getCommands, isAction } from '../../src/agent/commands/index.js';
import { vision } from '../../src/agent/vision/index.js';
import { visionOf } from '../../src/agent/vision/points.js';
import { VisionInterpreter } from '../../src/agent/vision/vision_interpreter.js';
import { visionSettings } from '../../src/agent/vision/vision_settings.js';

const LOOKS = ['!lookAtPlayer', '!lookAtPosition'];
const ON = { allow_vision: true, fair_play: 'off' };

/** How the action runner ends an action that gave this result. */
const ended = result => ({ ...result, message: result.text, interrupted: false });

/** An agent whose bot has yet to spawn: `spawn(agent)` puts it in the world. */
const agentAtLogin = (profile = {}) => ({
    name: 'Andy', bot: new EventEmitter(), prompter: { profile }, blocked_actions: [],
    actions: { runAction: async (_label, fn) => ended(await fn()) },
});
const spawn = agent => {
    agent.bot.entity = { position: { x: 0, y: 64, z: 0 } };
    agent.bot.emit('spawn');
};

/** A stand-in for the interpreter: the real one draws with the graphics card. */
function standIn() {
    const made = [];
    const interpreter = agent => {
        const one = {
            agent, closed: 0,
            lookAtPlayer: (name, direction) => Promise.resolve(`Looking ${direction} ${name}`),
            lookAtPosition: (x, y, z) => Promise.resolve(`Looking at ${x}, ${y}, ${z}`),
            close() { this.closed++; },
        };
        made.push(one);
        return one;
    };
    return { made, interpreter };
}

test('vision is on with allow_vision, unless fair play limits what the bot sees', () => {
    const on = (config, profile = {}) => vision.enabled(config, profile);
    assert.equal(on({}), false, 'off unless asked for');
    assert.equal(on({ allow_vision: false, fair_play: 'off' }), false);
    assert.equal(on(ON), true);
    assert.equal(on({ allow_vision: true, fair_play: 'strict' }), false, 'the camera draws dark places lit');
    assert.equal(on({ allow_vision: true, fair_play: 'strict' }, { fair_play: 'off' }), true, 'a profile turning fair play off');
    assert.equal(on({ allow_vision: true, fair_play: 'off' }, { fair_play: 'strict' }), false, 'a profile turning it on');
    assert.equal(on({ allow_vision: true, fair_play: 'custom', fair_play_custom: { sight: 'all' } }), true, 'sight all holds nothing back');
    assert.equal(on({ allow_vision: true, fair_play: 'custom', fair_play_custom: { fov_degrees: 360 } }), false);
    assert.equal(on({ allow_vision: true, fair_play: 'nonsense' }), false);
});

test('the module and native vision\'s tools read allow_vision the same way', () => {
    for (const allow_vision of [true, 'true', 1, false, 0, '', null, undefined]) {
        const config = { allow_vision, native_vision: true, fair_play: 'off' };
        assert.equal(vision.enabled(config, {}), visionSettings({}, config).nativeVision, String(allow_vision));
        assert.equal(vision.enabled(config, {}), Boolean(allow_vision));
    }
});

test('an agent without vision has no camera and no look commands', async () => {
    for (const config of [{ allow_vision: false, fair_play: 'off' }, { allow_vision: true, fair_play: 'strict' }]) {
        const agent = agentAtLogin();
        assert.equal(runAlone(vision, agent, { config, ...standIn() }), null);
        spawn(agent);
        assert.equal(visionOf(agent), null);
        for (const name of LOOKS) assert.equal(getCommand(name, agent), undefined, name);
        assert.doesNotMatch(getCommandDocs(agent), /lookAtPlayer|lookAtPosition/, 'nor does its prompt list them');
        assert.match(await executeCommand(agent, '!lookAtPlayer("Steve", "at")'), /is not a command/, 'called anyway, it is refused');
        kernelOf(agent)?.dispose();
    }
});

test('with vision the look commands are the agent\'s from the start, and the camera once it is in the world', async t => {
    const agent = agentAtLogin();
    const { made, interpreter } = standIn();
    runAlone(vision, agent, { config: ON, interpreter });
    t.after(() => kernelOf(agent)?.dispose());
    for (const name of LOOKS) {
        assert.ok(getCommand(name, agent), `${name} is there`);
        assert.equal(isAction(name, agent), true, `${name} is an action`);
    }
    assert.deepEqual(getCommands(agent).slice(-2).map(command => command.name), LOOKS, 'after the stock commands');
    assert.match(getCommandDocs(agent), /lookAtPlayer/);
    assert.equal(visionOf(agent), null, 'no camera before the bot has a world to draw');
    assert.equal(made.length, 0);
    assert.match(await getCommand('!lookAtPosition', agent).perform(agent, 1, 2, 3), /not ready/);
    assert.match(await getCommand('!lookAtPlayer', agent).perform(agent, 'Steve', 'at'), /not ready/);

    spawn(agent);
    assert.equal(made.length, 1);
    assert.equal(made[0].agent, agent, 'made for this agent');
    assert.equal(visionOf(agent), made[0]);
    assert.equal(visionOf(agent.bot), made[0], 'asked of the bot, the same');
    agent.bot.emit('spawn');
    assert.equal(made.length, 1, 'one camera for the agent\'s whole life, not one a respawn');
});

test('the camera waits until the agent has got the bot out of water it spawned in', async t => {
    const agent = agentAtLogin();
    let out;
    agent.spawnSettled = new Promise(resolve => { out = resolve; });
    const { made, interpreter } = standIn();
    runAlone(vision, agent, { config: ON, interpreter });
    t.after(() => kernelOf(agent)?.dispose());
    spawn(agent);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(made.length, 0, 'loading what it draws with would hold the bot under');
    assert.equal(visionOf(agent), null);
    out();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(visionOf(agent), made[0]);
});

test('taken off the agent while the camera waits, none is made', async () => {
    const agent = agentAtLogin();
    let out;
    agent.spawnSettled = new Promise(resolve => { out = resolve; });
    const { made, interpreter } = standIn();
    runAlone(vision, agent, { config: ON, interpreter });
    spawn(agent);
    kernelOf(agent).remove('vision');
    out();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(made.length, 0);
    kernelOf(agent).dispose();
});

test('the look commands run as actions, through the agent\'s interpreter', async t => {
    const agent = agentAtLogin();
    const labels = [];
    agent.actions.runAction = async (label, fn) => { labels.push(label); return ended(await fn()); };
    runAlone(vision, agent, { config: ON, ...standIn() });
    t.after(() => kernelOf(agent)?.dispose());
    spawn(agent);
    assert.equal(await getCommand('!lookAtPlayer', agent).perform(agent, 'Steve', 'with'), 'Looking with Steve');
    assert.equal(await getCommand('!lookAtPosition', agent).perform(agent, 1, 2, 3), 'Looking at 1, 2, 3');
    assert.deepEqual(labels, ['action:lookAtPlayer', 'action:lookAtPosition']);
    assert.match(await getCommand('!lookAtPlayer', agent).perform(agent, 'Steve', 'around'), /Invalid direction/);
    assert.equal(labels.length, 2, 'a direction that is none is refused before the action starts');
});

test('taken off the agent, the commands go and the camera is closed', t => {
    const agent = agentAtLogin();
    const { made, interpreter } = standIn();
    runAlone(vision, agent, { config: ON, interpreter });
    t.after(() => kernelOf(agent)?.dispose());
    spawn(agent);
    kernelOf(agent).remove('vision');
    assert.equal(made[0].closed, 1, 'its workers and graphics context are freed');
    assert.equal(visionOf(agent), null);
    for (const name of LOOKS) assert.equal(getCommand(name, agent), undefined, name);
});

test('the interpreter closes each camera it made', () => {
    const closed = [];
    const camera = name => ({ close: () => closed.push(name) });
    const interpreter = Object.assign(Object.create(VisionInterpreter.prototype), { camera: camera('native') });
    interpreter.close();
    assert.deepEqual(closed, ['native']);
    Object.assign(interpreter, { camera: undefined, legacyCamera: camera('legacy') });
    interpreter.close();
    assert.deepEqual(closed, ['native', 'legacy']);
    Object.assign(interpreter, { legacyCamera: undefined });
    interpreter.close(); // no camera started: nothing to close
    assert.equal(closed.length, 2);
});
