// !followPlayer is resumable: an endless follow that a mode interrupts picks up again when the bot is idle. A
// follow given a number of seconds is over when they are up, and a mode cutting in on it ends it too. Resumed,
// it would start its full time again, every time the bot went idle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import registryFactory from 'prismarine-registry';
import rootSettings from '../settings.js';
import { ActionManager } from '../src/agent/action_manager.js';
import { guardBotActions } from '../src/agent/action_context.js';
import { getCommand } from '../src/agent/commands/index.js';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function setup(t) {
    t.mock.method(console, 'log', () => {});
    const me = { id: 0, type: 'player', username: 'Bot', position: new Vec3(0, 64, 0) };
    const steve = { id: 1, type: 'player', username: 'Steve', position: new Vec3(3, 64, 0) };
    const bot = Object.assign(new EventEmitter(), {
        username: 'Bot', output: '', interrupt_code: false, entity: me,
        registry: registryFactory(rootSettings.minecraft_version),
        entities: { 0: me, 1: steve }, players: { Steve: { username: 'Steve' } },
        modes: { exists: () => true, isOn: () => false, pause() {}, unpause() {}, unPauseAll() {} },
        pathfinder: { setMovements() {}, setGoal() {}, stop() {}, isMoving: () => false },
    });
    guardBotActions(bot);
    const agent = {
        bot,
        self_prompter: { isActive: () => false },
        clearBotLogs() { bot.output = ''; bot.interrupt_code = false; },
        requestInterrupt() { bot.interrupt_code = true; },
    };
    agent.actions = new ActionManager(agent);
    return { agent, bot };
}

test('a timed follow whose time is up is not started again when the bot is idle', async t => {
    const { agent } = setup(t);
    const result = await getCommand('!followPlayer').perform(agent, 'Steve', 3, 0);
    assert.match(result, /following player Steve/);
    assert.equal(agent.actions.resume_func, null);
    assert.equal((await agent.actions.resumeAction()).success, false, 'nothing to resume');
});

test('a timed follow that a mode interrupts is over, and is not resumed with its full time', async t => {
    const { agent } = setup(t);
    const following = getCommand('!followPlayer').perform(agent, 'Steve', 3, 60);
    await wait(20);
    assert.equal(agent.actions.currentActionLabel, 'action:followPlayer');
    await agent.actions.runAction('mode:self_defense', async () => {}, { timeout: 0 });
    await following;
    assert.equal(agent.actions.resume_func, null);
});

test('an endless follow that a mode interrupts is still resumed', async t => {
    const { agent } = setup(t);
    const following = getCommand('!followPlayer').perform(agent, 'Steve', 3, -1);
    await wait(20);
    await agent.actions.runAction('mode:self_defense', async () => {}, { timeout: 0 });
    await following;
    assert.equal(agent.actions.resume_name, 'action:followPlayer');
    agent.actions.cancelResume();
    await wait(600); // the interrupted loop wakes once more and sees that it was stopped
});
