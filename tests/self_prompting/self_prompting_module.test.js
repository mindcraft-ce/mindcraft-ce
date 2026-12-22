// Self-prompting as a module (src/agent/self_prompting/): what the agent has with it and without it, and the
// clock that starts the loop again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { kernelOf, runAlone } from '../../src/agent/framework/index.js';
import { getCommand, getCommandDocs, getCommands, isAction, parseCommandMessage, truncCommandMessage } from '../../src/agent/commands/index.js';
import convoManager from '../../src/agent/conversation.js';
import { selfPrompting } from '../../src/agent/self_prompting/index.js';
import { NO_SELF_PROMPTING, selfPrompterOf } from '../../src/agent/self_prompting/points.js';
import { SelfPrompter } from '../../src/agent/self_prompter.js';

/** An agent standing in the world: its bot has no events, so the kernel takes it as spawned. */
const agentInWorld = (more = {}) => ({
    name: 'Andy', bot: { entity: { position: { x: 0, y: 64, z: 0 } } },
    isIdle: () => true, openChat() {}, actions: { stop: () => Promise.resolve() }, handleMessage: () => Promise.resolve(true),
    ...more,
});

test('without the module the agent has no goal, and asking it to take one says so', async () => {
    const agent = agentInWorld();
    const none = selfPrompterOf(agent);
    assert.equal(none, NO_SELF_PROMPTING);
    assert.equal(none.isStopped(), true);
    assert.equal(none.isActive(), false);
    assert.match(none.start('build a house'), /no self-prompting/);
    await none.stop();
    assert.equal(none.shouldInterrupt(true), false);
    assert.equal(getCommand('!goal', agent), undefined, 'and it has no !goal');
});

test('the stand-in for no self-prompting answers everything the self-prompter does', () => {
    const asked = Object.getOwnPropertyNames(SelfPrompter.prototype).filter(name => name !== 'constructor' && name !== 'startLoop');
    for (const name of asked) assert.equal(typeof NO_SELF_PROMPTING[name], 'function', `${name} is answered`);
    const own = new SelfPrompter({});
    assert.equal(NO_SELF_PROMPTING.state, own.state, 'it is stopped, as a new self-prompter is');
    assert.equal(NO_SELF_PROMPTING.prompt, own.prompt);
});

test('the module makes the agent\'s self-prompter, and its !goal and !endGoal are actions while it is on', t => {
    const agent = agentInWorld();
    const prompter = runAlone(selfPrompting, agent);
    t.after(() => kernelOf(agent)?.dispose());
    assert.ok(prompter instanceof SelfPrompter);
    assert.equal(selfPrompterOf(agent), prompter);
    assert.equal(selfPrompterOf(agent.bot), prompter, 'asked of the bot, the same');
    for (const name of ['!goal', '!endGoal']) {
        assert.ok(getCommand(name, agent), `${name} is there`);
        assert.equal(isAction(name, agent), true, `${name} is an action`);
    }
    assert.deepEqual(getCommands(agent).slice(-2).map(command => command.name), ['!goal', '!endGoal'], 'after the stock commands');
    kernelOf(agent).remove('self_prompting');
    assert.equal(selfPrompterOf(agent), NO_SELF_PROMPTING);
    assert.equal(getCommand('!goal', agent), undefined, 'the commands go with it');
    assert.equal(getCommand('!endGoal', agent), undefined);
});

test('a goal typed without quotes is read whole, as for any command with one string parameter', t => {
    const agent = agentInWorld();
    runAlone(selfPrompting, agent);
    t.after(() => kernelOf(agent)?.dispose());
    // The command is the agent's own, so the parser finds it only when it is asked for this agent.
    assert.deepEqual(parseCommandMessage('!goal build a small house', agent), { commandName: '!goal', args: ['build a small house'] });
    assert.equal(truncCommandMessage('!goal build a small house', agent), '!goal build a small house');
});

test('blocked_actions cannot take !goal from the agent, and can take !endGoal', t => {
    const agent = agentInWorld({ blocked_actions: ['!goal', '!endGoal'] });
    runAlone(selfPrompting, agent);
    t.after(() => kernelOf(agent)?.dispose());
    assert.ok(getCommand('!goal', agent));
    assert.equal(getCommand('!endGoal', agent), undefined);
    assert.match(getCommandDocs(agent), /^!goal: /m);
    assert.doesNotMatch(getCommandDocs(agent), /^!endGoal: /m);
});

test('!goal sets the goal through the module, and !endGoal stops it', async t => {
    t.mock.method(console, 'log', () => {});
    const agent = agentInWorld({ handleMessage: () => new Promise(() => {}) });
    const prompter = runAlone(selfPrompting, agent);
    t.after(() => kernelOf(agent)?.dispose());
    await getCommand('!goal', agent).perform(agent, 'gather wood');
    assert.equal(prompter.isActive(), true);
    assert.equal(prompter.prompt, 'gather wood');
    // The loop's turn never answers here, so the stop does not wait for it.
    prompter.loop_active = false;
    assert.equal(await getCommand('!endGoal', agent).perform(agent), 'Self-prompting stopped.');
    assert.equal(prompter.isStopped(), true);
});

test('!goal with nothing in it is refused and says so, and does not bring an ended goal back', async t => {
    t.mock.method(console, 'log', () => {});
    const agent = agentInWorld();
    const prompter = runAlone(selfPrompting, agent);
    t.after(() => kernelOf(agent)?.dispose());
    const goal = getCommand('!goal', agent);
    assert.match(await goal.perform(agent, ''), /goal/i, 'with no goal before it');
    prompter.prompt = 'gather wood'; // a goal that has ended leaves its prompt behind
    for (const empty of ['', '   ']) {
        assert.match(await goal.perform(agent, empty), /goal/i);
        assert.equal(prompter.isStopped(), true);
    }
    // In a conversation the goal would only be put down to wait.
    t.mock.method(convoManager, 'inConversation', () => true);
    assert.match(await goal.perform(agent, ''), /goal/i);
    assert.equal(prompter.isStopped(), true);
    assert.equal(prompter.prompt, 'gather wood');
});

test('once the bot is in the world, the module\'s clock hands the self-prompter the time gone by', t => {
    t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
    const agent = agentInWorld();
    const prompter = runAlone(selfPrompting, agent);
    t.after(() => kernelOf(agent)?.dispose());
    const deltas = [];
    prompter.update = delta => deltas.push(delta);
    t.mock.timers.tick(300);
    t.mock.timers.tick(300);
    assert.deepEqual(deltas, [300, 300]);
    kernelOf(agent).remove('self_prompting');
    t.mock.timers.tick(300);
    assert.equal(deltas.length, 2, 'taken off, its clock stops');
});

test('an error in one update is reported, and the clock goes on', t => {
    t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
    const reported = t.mock.method(console, 'error', () => {});
    const agent = agentInWorld();
    const prompter = runAlone(selfPrompting, agent);
    t.after(() => kernelOf(agent)?.dispose());
    let calls = 0;
    prompter.update = () => { if (++calls === 1) throw new Error('a bad tick'); };
    t.mock.timers.tick(300);
    t.mock.timers.tick(300);
    assert.equal(calls, 2);
    assert.equal(reported.mock.callCount(), 1);
});

test('at the agent\'s end the clock stops, so the loop is not started again while the modules save', async t => {
    t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
    const agent = agentInWorld();
    const prompter = runAlone(selfPrompting, agent);
    t.after(() => kernelOf(agent)?.dispose());
    let calls = 0;
    prompter.update = () => { calls++; };
    t.mock.timers.tick(300);
    const ended = kernelOf(agent).end({ deadlineMs: 0 });
    t.mock.timers.tick(900);
    assert.equal(calls, 1);
    await ended;
});
