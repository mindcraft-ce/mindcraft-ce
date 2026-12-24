// What a command changes of what the bot keeps (its goal, its chat) is in the memory file once the command has run. A bot
// that crashes is started again from that file, so a goal that was ended would otherwise be taken up again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Agent } from '../src/agent/agent.js';
import { History } from '../src/agent/history.js';
import { kernelOf, runAlone } from '../src/agent/framework/index.js';
import { selfPrompting } from '../src/agent/self_prompting/index.js';
import { ACTIVE, STOPPED } from '../src/agent/self_prompter.js';
import { setSettings } from '../src/agent/settings.js';

// History is written under the current folder.
const root = process.cwd();
const temporary = mkdtempSync(path.join(tmpdir(), 'mindcraft-commands-saved-'));
test.before(() => process.chdir(temporary));
test.after(() => { process.chdir(root); rmSync(temporary, { recursive: true, force: true }); });

let bots = 0;

/** An agent on text commands, in the world, with a real history and goal. Its model answers `reply`. */
async function agentWith(t, { goal = 'build a house', reply = '', spawned = true } = {}) {
    for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {});
    t.after(() => setSettings({}));
    setSettings({ max_messages: 50, num_examples: 0, blocked_actions: [], max_commands: 5, show_command_syntax: 'none' });
    const agent = Object.assign(Object.create(Agent.prototype), {
        name: `Saver${++bots}`, blocked_actions: [], spawned, shut_up: false,
        legacyStopGeneration: 0, legacyTurns: 0, legacyStoppedBefore: 0, player_message_generation: 0,
        prompter: { use_brain: false, use_tools: false, profile: {}, promptConvo: () => Promise.resolve(reply) },
        bot: Object.assign(new EventEmitter(), { modes: { behavior_log: '', flushBehaviorLog: () => '' } }),
        actions: { stop: () => Promise.resolve(), cancelResume() {} },
        isIdle: () => true, openChat() {}, routeResponse: () => Promise.resolve(),
    });
    mkdirSync(`bots/${agent.name}`, { recursive: true });
    agent.history = new History(agent);
    const prompter = runAlone(selfPrompting, agent);
    t.after(() => kernelOf(agent)?.dispose());
    // The goal's own turns are never answered: only what the player says is.
    const handleMessage = agent.handleMessage;
    agent.handleMessage = function (source, ...rest) {
        return source === 'system' ? new Promise(() => {}) : handleMessage.call(this, source, ...rest);
    };
    if (goal) prompter.start(goal);
    agent.history.add('Steve', 'hello');
    if (spawned) await agent.history.save();
    return agent;
}
const onDisk = agent => JSON.parse(readFileSync(agent.history.memory_fp, 'utf8'));

for (const command of ['!endGoal', '!stfu']) {
    test(`a goal a player ends with ${command} is saved as ended`, async t => {
        const agent = await agentWith(t);
        assert.equal(onDisk(agent).self_prompting_state, ACTIVE, 'the scene: saved while it was on');
        await agent.handleMessage('Steve', command);
        assert.equal(onDisk(agent).self_prompting_state, STOPPED);
        assert.equal(onDisk(agent).self_prompt, null);
    });

    test(`so is one a model ends with ${command}`, async t => {
        const agent = await agentWith(t, { reply: command });
        await agent.handleMessage('Steve', 'be quiet and leave it', 1);
        assert.equal(onDisk(agent).self_prompting_state, STOPPED);
    });
}

test('a goal a player sets, and a chat a player clears, are saved', async t => {
    const agent = await agentWith(t, { goal: null });
    await agent.handleMessage('Steve', '!goal("dig a moat")');
    assert.equal(onDisk(agent).self_prompt, 'dig a moat');
    assert.equal(onDisk(agent).turns.length, 1);
    await agent.handleMessage('Steve', '!clearChat');
    assert.deepEqual(onDisk(agent).turns, []);
});

test('what a command changed before it failed is saved, and the failure is still told', async t => {
    const agent = await agentWith(t);
    const fails = () => { agent.history.clear(); return Promise.reject(new Error('no such luck')); };
    await assert.rejects(agent.runUserCommand('ADMIN', '!clearChat', fails), /no such luck/);
    assert.deepEqual(onDisk(agent).turns, []);
});

test('a command run before the bot has spawned leaves the file of its last session alone', async t => {
    const agent = await agentWith(t, { goal: null, spawned: false });
    await agent.runUserCommand('ADMIN', '!help', () => Promise.resolve('ok'));
    assert.equal(existsSync(agent.history.memory_fp), false);
});
