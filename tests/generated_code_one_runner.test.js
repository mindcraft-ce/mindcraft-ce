// All model-written code runs through the coder's runner, in the same sandbox as !newAction's: the executeCode
// tool's one-off code and generated augments alike. Each keeps what its prompt promises (bot, skills, world,
// Vec3, log; agent for executeCode; args for an augment), its action wrapper and its result.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setSettings } from '../src/agent/settings.js';
import { ExecutorCodeAgent } from '../src/agent/agents/executor.js';
import { CodeAgent, getAugmentRegistry } from '../src/agent/agents/code.js';

// What the code sees of its surroundings, as one line.
const LOOK_AROUND = '[typeof process, typeof require, typeof skills.log, typeof world.getInventoryCounts, typeof Vec3, typeof log]';

function makeAgent(t, function_body) {
    setSettings({ allow_insecure_coding: true, code_timeout_mins: 1 });
    t.after(() => setSettings({}));
    t.mock.method(console, 'log', () => {});
    const bot = { output: '', interrupt_code: false, modes: { pause() {} } };
    const labels = [];
    return {
        labels,
        agent: {
            name: 'Andy',
            bot,
            prompter: {
                profile: { executor_agent: 'x', code_agent: 'x' },
                requestTools: () => Promise.resolve([JSON.stringify({ is_complete: true, function_body })]),
            },
            actions: {
                // like the action manager: an exception becomes a failed result
                runAction: async (label, fn) => {
                    labels.push(label);
                    try { await fn(); return { status: 'ok', message: bot.output }; }
                    catch (error) { return { status: 'failed', message: error.message, text: error.message }; }
                },
            },
        },
    };
}

test('executeCode runs in the same sandbox as !newAction, and returns what the code returns', async t => {
    const { agent, labels } = makeAgent(t,
        `log(bot, "looked"); return ${LOOK_AROUND}.join(",") + "|" + agent.name + "|" + typeof agent.actions;`);
    const result = await new ExecutorCodeAgent(agent).executeTask('look around', '');
    assert.equal(result, 'undefined,function,function,function,function,function|Andy|undefined');
    assert.match(agent.bot.output, /looked/);
    assert.deepEqual(labels, ['action:executeCode']);
});

test('executeCode reports what the code threw, null included', async t => {
    const { agent } = makeAgent(t, 'throw null;');
    const result = await new ExecutorCodeAgent(agent)._executeCode('throw null;');
    assert.equal(result, 'null');
});

test('a generated augment runs in the same sandbox, with its args, and is not written out as a module', async t => {
    const { agent, labels } = makeAgent(t, `log(bot, "count " + args.count + " " + ${LOOK_AROUND}.join(","));`);
    const coder = new CodeAgent(agent);
    const tool = await coder.generateAugment({
        augment_name: 'countUp', description: 'Counts.', task_context: '',
        parameters: [{ name: 'count', type: 'integer', description: 'how far', required: true }],
    });
    assert.ok(tool, 'the augment was made');
    assert.equal(getAugmentRegistry(agent).get('countUp'), tool);
    assert.deepEqual(tool.parameters.map(p => p.name), ['count']);
    const message = await tool.execute(agent, 3);
    assert.match(message, /count 3 undefined,function,function,function,function,function/);
    assert.deepEqual(labels, ['action:countUp']);
    const module = fileURLToPath(new URL('../src/agent/commands/tools/augments/Andy-countUp.js', import.meta.url));
    assert.equal(existsSync(module), false);
});

test('an augment whose code does not parse is not registered', async t => {
    const { agent } = makeAgent(t, 'this is not javascript {');
    const tool = await new CodeAgent(agent).generateAugment({
        augment_name: 'broken', description: 'Broken.', task_context: '', parameters: [],
    });
    assert.equal(tool, null);
    assert.equal(getAugmentRegistry(agent).has('broken'), false);
});
