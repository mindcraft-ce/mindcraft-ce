import assert from 'node:assert/strict';
import test from 'node:test';
import { SelfPrompter } from '../src/agent/self_prompter.js';
import { goalCommands } from '../src/agent/self_prompting/commands.js';
import { SELF_PROMPTER } from '../src/agent/self_prompting/points.js';
import { answer } from './helpers/slots.js';

function deferred() {
    let resolve, reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function createAgent(overrides = {}) {
    return {
        isIdle: () => true,
        openChat: () => {},
        actions: {
            stop: () => Promise.resolve(),
        },
        handleMessage: () => Promise.resolve(true),
        ...overrides,
    };
}

test('pausing or stopping while the loop is inactive does not leave interrupt stuck or block resume', async t => {
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});

    const calls = [];
    let prompter;
    const gate = deferred();
    const agent = createAgent({
        handleMessage: async (_source, message) => {
            calls.push({ message, interrupted: prompter.shouldInterrupt(true) });
            await gate.promise;
            return false;
        },
    });
    prompter = new SelfPrompter(agent);
    prompter.setPromptPaused('collect oak logs');
    prompter.state = 1; // ACTIVE while loop_active is false (e.g. between user action and idle restart)

    await prompter.pause();
    assert.equal(prompter.isPaused(), true);
    assert.equal(prompter.loop_active, false);
    assert.equal(prompter.interrupt, false);
    assert.equal(prompter.shouldInterrupt(true), false, 'system turns during a paused goal must not be interrupted');

    prompter.start();
    await Promise.resolve();
    assert.equal(calls.length, 1, 'resuming a paused goal should enter startLoop immediately');
    assert.equal(calls[0].interrupted, false);
    assert.match(calls[0].message, /collect oak logs/);

    const stopPromise = prompter.stop();
    gate.resolve();
    await stopPromise;

    // Stopping again when loop_active is already false must also keep interrupt cleared.
    await prompter.stop();
    assert.equal(prompter.interrupt, false);

    const nextGate = deferred();
    agent.handleMessage = async (_source, message) => {
        calls.push({ message, interrupted: prompter.shouldInterrupt(true) });
        await nextGate.promise;
        return false;
    };
    prompter.start('mine cobblestone');
    await Promise.resolve();
    assert.equal(calls.length, 2, 'starting a new goal after an inactive stop should prompt immediately');
    assert.match(calls[1].message, /mine cobblestone/);

    const finalStop = prompter.stop();
    nextGate.resolve();
    await finalStop;
});

test('pause and stop wait for an in-flight loop turn and do not count interrupted turns as failed attempts', async t => {
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});

    const turn3 = deferred();
    const chats = [];
    let turns = 0;
    let observedLoopInterrupt = false;
    let prompter;

    const agent = createAgent({
        openChat: msg => chats.push(msg),
        handleMessage: async (_source, _message, _max, onResult) => {
            turns++;
            if (turns < 3) {
                onResult({stalled: false, progressed: true, usedTool: true});
                return true;
            }
            await turn3.promise;
            observedLoopInterrupt = prompter.shouldInterrupt(true);
            return false;
        },
    });
    prompter = new SelfPrompter(agent);
    prompter.cooldown = 0;

    prompter.start('dig a tunnel');
    while (turns < 3) {
        await new Promise(resolve => setImmediate(resolve));
    }

    let pauseDone = false;
    const pausing = prompter.pause().then(() => {
        pauseDone = true;
    });
    await Promise.resolve();
    assert.equal(pauseDone, false, 'pause() must not resolve while startLoop is still inside handleMessage');

    turn3.resolve();
    await pausing;

    assert.equal(observedLoopInterrupt, true);
    assert.equal(prompter.loop_active, false);
    assert.equal(prompter.interrupt, false);
    assert.equal(prompter.isPaused(), true, 'interrupted 3rd turn must not flip PAUSED state to STOPPED');
    assert.deepEqual(chats, []);
});

test('text-only goal turns stay active, add a no-action note and back off; native prompts use tools', async t => {
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});

    const prompts = [], counts = [], active = [], times = [];
    let turns = 0, prompter;
    const agent = createAgent({
        prompter: {use_tools: true},
        handleMessage: async (_source, message, _max, onResult) => {
            turns++;
            prompts.push(message);
            counts.push(prompter.stallCount);
            active.push(prompter.isActive());
            times.push(Date.now());
            if (turns <= 2) {
                onResult({stalled: false, progressed: false, usedTool: false});
                return false;
            }
            onResult({stalled: false, progressed: true, usedTool: true});
            if (turns === 3) return true;
            await prompter.stop(false);
            return true;
        },
    });
    prompter = new SelfPrompter(agent);
    prompter.cooldown = 0;
    prompter.stallBackoff = [20, 50, 80];
    prompter.start('mine obsidian');
    while (prompter.loop_active) await new Promise(resolve => setImmediate(resolve));

    assert.equal(turns, 4);
    assert.deepEqual(counts, [0, 1, 2, 0]);
    assert.ok(active.every(Boolean), 'the goal stays active across text-only attempts');
    assert.match(prompts[0], /Use the available native tools/);
    assert.match(prompts[0], /endGoal/);
    assert.doesNotMatch(prompts[0], /!commandName/);
    assert.match(prompts[1], /replied without taking an action/);
    assert.match(prompts[1], /endGoal/);
    assert.match(prompts[2], /replied without taking an action/);
    assert.doesNotMatch(prompts[3], /replied without taking an action/);
    assert.ok(times[1] - times[0] >= 15, 'first no-action turn backs off');
    assert.ok(times[2] - times[1] >= 45, 'second consecutive no-action turn backs off further');
});

test('failed goal attempts are not called text-only replies and still back off', async t => {
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});

    const prompts = [], counts = [];
    let turns = 0, prompter;
    const agent = createAgent({
        handleMessage: async (_source, message, _max, onResult) => {
            turns++;
            prompts.push(message);
            counts.push(prompter.stallCount);
            if (turns === 1) {
                onResult({stalled: false, progressed: false, usedTool: false, failed: true, cancelled: false, error: 'gateway down'});
                return false;
            }
            await prompter.stop(false);
            return false;
        },
    });
    prompter = new SelfPrompter(agent);
    prompter.cooldown = 0;
    prompter.stallBackoff = [10];
    prompter.start('mine obsidian');
    while (prompter.loop_active) await new Promise(resolve => setImmediate(resolve));
    assert.equal(turns, 2);
    assert.deepEqual(counts, [0, 1]);
    assert.match(prompts[1], /previous attempt failed before completing/);
    assert.doesNotMatch(prompts[1], /replied without taking an action/);
});

test('legacy and Brain self-prompts use their own available actions', async t => {
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});

    for (const [name, prompterProfile, expected, forbidden] of [
        ['legacy', {use_tools: false}, /!commandName/, /native tools|endGoal when/],
        ['brain', {use_tools: true, use_brain: true}, /Brain supervision tools/, /endGoal/],
    ]) {
        const prompts = [];
        let prompter, turns = 0;
        const agent = createAgent({
            prompter: prompterProfile,
            handleMessage: async (_source, message, _max, onResult) => {
                turns++;
                prompts.push(message);
                if (name === 'legacy' && turns === 1) {
                    onResult({stalled: false, progressed: false, usedTool: false});
                    return false;
                }
                onResult({stalled: false, progressed: true, usedTool: true});
                await prompter.stop(false);
                return true;
            },
        });
        prompter = new SelfPrompter(agent);
        prompter.cooldown = 0;
        prompter.stallBackoff = [0];
        prompter.start('finish task');
        while (prompter.loop_active) await new Promise(resolve => setImmediate(resolve));
        assert.match(prompts[0], expected);
        assert.doesNotMatch(prompts[0], forbidden);
        if (name === 'legacy') {
            assert.match(prompts[1], /!commandName/);
            assert.match(prompts[1], /!endGoal/);
        }
    }
});

test('stalled goal attempts keep the goal active, add a stall note and back off retries', async t => {
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});

    const prompts = [], counts = [], active = [], times = [];
    let turns = 0, prompter;
    const agent = createAgent({
        handleMessage: async (_source, message, _max, onResult) => {
            turns++;
            prompts.push(message);
            counts.push(prompter.stallCount);
            active.push(prompter.isActive());
            times.push(Date.now());
            if (turns === 1) onResult({stalled: true, stallKind: 'repeat', progressed: false, usedTool: true});
            else if (turns === 2) onResult({stalled: true, stallKind: 'cycle', progressed: false, usedTool: true});
            else if (turns === 3) onResult({stalled: true, stallKind: 'no_progress', progressed: true, usedTool: true});
            else if (turns === 4) onResult({stalled: false, progressed: false, usedTool: true});
            else { await prompter.stop(false); return false; }
            return true;
        },
    });
    prompter = new SelfPrompter(agent);
    prompter.cooldown = 0;
    prompter.stallBackoff = [20, 50, 80];
    prompter.start('mine obsidian');
    while (prompter.loop_active) await new Promise(resolve => setImmediate(resolve));

    assert.equal(turns, 5);
    assert.deepEqual(counts, [0, 1, 2, 3, 4]);
    assert.ok(active.every(Boolean), 'the goal stays active across stalled attempts');
    assert.doesNotMatch(prompts[0], /stalled/);
    assert.match(prompts[1], /previous attempt stalled/);
    assert.match(prompts[1], /repeated the same tool call/);
    assert.match(prompts[2], /cycle of tool calls/);
    assert.match(prompts[3], /made some progress before stalling/);
    assert.match(prompts[4], /used tools without making progress/);
    assert.ok(times[1] - times[0] >= 15, 'first stall uses the first backoff delay');
    assert.ok(times[2] - times[1] >= 45, 'a second consecutive stall backs off further');
    assert.ok(times[3] - times[2] >= 75, 'a stalled attempt with earlier progress also backs off');
});

test('!goal is refused in Brain mode instead of advertising unavailable endGoal', async () => {
    const agent = {prompter: {use_brain: true}};
    answer(agent, SELF_PROMPTER, {start() { throw new Error('must not start'); }, setPromptPaused() { throw new Error('must not pause'); }});
    const result = await goalCommands.find(command => command.name === '!goal').perform(agent, 'mine obsidian');
    assert.match(result, /not used in Brain mode/);
});

test('stop cancels an active cooldown timer immediately without waiting for cooldown expiry', async t => {
    t.mock.method(console, 'log', () => {});

    let turns = 0;
    const agent = createAgent({
        handleMessage: () => {
            turns++;
            return Promise.resolve(true);
        },
    });
    const prompter = new SelfPrompter(agent);
    prompter.cooldown = 60_000;

    prompter.start('patrol base');
    while (turns < 1) {
        await Promise.resolve();
    }
    await Promise.resolve();

    const startedAt = Date.now();
    await prompter.stop();
    assert.ok(Date.now() - startedAt < 1000, 'stop() should cancel cooldown sleep immediately');
    assert.equal(prompter.loop_active, false);
    assert.equal(prompter.interrupt, false);
    assert.equal(prompter.isStopped(), true);
});

test('shouldInterrupt stops the active self-prompt turn after stop() sets state to STOPPED, including re-entrant !endGoal', async t => {
    t.mock.method(console, 'log', () => {});

    let modelCalls = 0;
    let prompter;

    const agent = createAgent({
        handleMessage: async () => {
            for (let i = 0; i < 3; i++) {
                if (prompter.shouldInterrupt(true)) break;
                modelCalls++;
                // Simulate !endGoal calling stop() re-entrantly from inside handleMessage
                await prompter.stop();
            }
            return true;
        },
    });
    prompter = new SelfPrompter(agent);
    prompter.start('craft torches');
    while (prompter.loop_active) {
        await new Promise(resolve => setImmediate(resolve));
    }

    assert.equal(modelCalls, 1, 'handleMessage command chain must break immediately after !endGoal stops self-prompting');
    assert.equal(prompter.isStopped(), true);
    assert.equal(prompter.interrupt, false);

    // Also verify external stop(false) interrupts the in-flight loop turn without interrupting unrelated system turns.
    const llmReply = deferred();
    let inLoopInterrupted = null;
    agent.handleMessage = async () => {
        await llmReply.promise;
        inLoopInterrupted = prompter.shouldInterrupt(true);
        return false;
    };

    prompter.start('plant wheat');
    await Promise.resolve();

    const stopping = prompter.stop(false);
    // Checked outside startLoop's async context while startLoop is still unwinding:
    const unrelatedSystemInterrupted = prompter.shouldInterrupt(true);
    llmReply.resolve();
    await stopping;

    assert.equal(inLoopInterrupted, true, 'in-flight self-prompt turn must see shouldInterrupt(true) === true after stop(false)');
    assert.equal(unrelatedSystemInterrupted, false, 'unrelated system turns outside startLoop must not be interrupted');
});

test('concurrent stopLoop and pause wait for loop exit and block idle update restarts while pausing', async t => {
    t.mock.method(console, 'log', () => {});

    const turn = deferred();
    const actionStop = deferred();
    let turns = 0;
    const agent = createAgent({
        actions: { stop: () => actionStop.promise },
        handleMessage: async () => {
            turns++;
            await turn.promise;
            return false;
        },
    });
    const prompter = new SelfPrompter(agent);
    prompter.cooldown = 50;

    prompter.start('chop birch');
    await Promise.resolve();
    assert.equal(turns, 1);

    // Fire-and-forget stopLoop (as modes.js does), followed immediately by pause() (as conversation.js does)
    const stoppingLoop = prompter.stopLoop();
    let pauseResolved = false;
    const pausing1 = prompter.pause().then(() => { pauseResolved = true; });
    const pausing2 = prompter.pause();

    turn.resolve();
    await stoppingLoop;
    assert.equal(prompter.loop_active, false);
    assert.equal(pauseResolved, false, 'pause() should still wait for actions.stop()');

    // While pause() is awaiting actions.stop(), update(delta) must not restart startLoop()
    prompter.update(500);
    await Promise.resolve();
    assert.equal(turns, 1);
    assert.equal(prompter.loop_active, false);

    actionStop.resolve();
    await Promise.all([pausing1, pausing2]);
    assert.equal(prompter.isPaused(), true);
});

test('starting a new goal while the previous loop is unwinding starts the new loop once teardown finishes', async t => {
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});

    const firstTurn = deferred();
    const secondTurn = deferred();
    const seen = [];
    const agent = createAgent({
        handleMessage: async (_source, message) => {
            seen.push(message);
            if (seen.length === 1) {
                await firstTurn.promise;
                return false;
            }
            await secondTurn.promise;
            return false;
        },
    });
    const prompter = new SelfPrompter(agent);

    prompter.start('first goal');
    await Promise.resolve();
    assert.equal(seen.length, 1);

    const stoppingFirst = prompter.stop(false);
    prompter.start('second goal');

    firstTurn.resolve();
    await stoppingFirst;
    for (let i = 0; i < 5 && seen.length < 2; i++) {
        await new Promise(resolve => setImmediate(resolve));
    }

    assert.equal(seen.length, 2, 'second goal should start automatically as soon as the interrupted loop exits');
    assert.match(seen[1], /second goal/);

    const finalStop = prompter.stop(false);
    secondTurn.resolve();
    await finalStop;
});

test('startLoop resets loop_active and interrupt if handleMessage rejects', async t => {
    t.mock.method(console, 'log', () => {});

    const agent = createAgent({
        handleMessage: () => Promise.reject(new Error('boom')),
    });
    const prompter = new SelfPrompter(agent);
    prompter.state = 1;
    prompter.prompt = 'test error cleanup';

    await assert.rejects(prompter.startLoop(), /boom/);
    assert.equal(prompter.loop_active, false);
    assert.equal(prompter.interrupt, false);
});
