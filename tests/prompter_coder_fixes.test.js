// Prompt code-task extraction, recorded system prompts, and the coder's ESLint prewarm/fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Prompter } from '../src/models/prompter.js';
import { setSettings } from '../src/agent/settings.js';
import { Coder } from '../src/agent/coder.js';
import { Agent } from '../src/agent/agent.js';

const root = process.cwd();

function tempCwd(t, prefix) {
    const dir = mkdtempSync(path.join(tmpdir(), prefix));
    process.chdir(dir);
    t.after(() => { process.chdir(root); rmSync(dir, { recursive: true, force: true }); });
    return dir;
}

function createPrompter(profile = {}) {
    setSettings({ base_profile: 'assistant', num_examples: 0, ...profile });
    const agent = { name: 'TestBot', history: { memory: '' }, blocked_actions: [] };
    return new Prompter(agent, { name: 'TestBot', model: 'ollama/test', cooldown: 0, ...profile });
}

test('$CODE_DOCS finds the newAction prompt through legacy syntax, nested parentheses and structured content', async t => {
    tempCwd(t, 'ce-code-docs-');
    const prompter = createPrompter();
    const seen = [];
    prompter.skill_libary.getRelevantSkillDocs = async (text, count) => {
        seen.push(text);
        return 'DOCS';
    };

    const cases = [
        [{ role: 'user', content: '!newAction("build a small (2x2) wall with \\"oak\\" planks")' },
            'build a small (2x2) wall with "oak" planks'],
        [{ role: 'user', content: [{ type: 'text', text: 'Please !newAction("dig (down) 3")' }] },
            'dig (down) 3'],
        [{ role: 'user', content: 'do it:\n```command\n{"name": "newAction", "params": {"prompt": "farm (wheat)"}}\n```' },
            'farm (wheat)'],
        // Execution uses the first command in a message, so documentation must use the first too.
        [{ role: 'user', content: '!newAction("dig first") !newAction("build second")' }, 'dig first'],
        [{ role: 'user', content: '```command\n{"name": "newAction", "params": {"prompt": "first json"}}\n```\n' +
            '```command\n{"name": "newAction", "params": {"prompt": "second json"}}\n```' }, 'first json'],
    ];
    for (const [message, expected] of cases) {
        const result = await prompter.replaceStrings('$CODE_DOCS', [message], null);
        assert.equal(result, 'DOCS');
        assert.equal(seen.at(-1), expected);
    }

    // Non-string content must not throw; the previous valid message is used.
    const mixed = [
        { role: 'user', content: '!newAction("older (task)")' },
        { role: 'user', content: { not: 'a string' } },
        { role: 'assistant', content: [{ type: 'image', url: 'ignored' }] },
    ];
    await prompter.replaceStrings('$CODE_DOCS', mixed, null);
    assert.equal(seen.at(-1), 'older (task)');
});

test('runUserCommand stores a bare UI newAction prompt in command form so $CODE_DOCS finds it', async t => {
    tempCwd(t, 'ce-code-docs-ui-');
    setSettings({ base_profile: 'assistant', num_examples: 0 });
    const agent = new Agent();
    const history = [];
    Object.assign(agent, {
        name: 'TestBot',
        bot: { modes: { behavior_log: '' } },
        history: { add: async (source, message) => { history.push([source, message]); } },
        routeResponse() {},
    });
    const result = await agent.runUserCommand('ADMIN', '!newAction', async () => 'done', 'build a wall\nwith "oak"');
    assert.equal(result, 'done');
    const prompter = createPrompter();
    const seen = [];
    prompter.skill_libary.getRelevantSkillDocs = async (text) => { seen.push(text); return 'DOCS'; };
    await prompter.replaceStrings('$CODE_DOCS', [{ role: 'user', content: history[0][1] }], null);
    assert.equal(seen.at(-1), 'build a wall\nwith "oak"');
});

test('Brain, Task and RP requests do not overwrite the conversation system prompt', async t => {
    tempCwd(t, 'ce-last-system-role-');
    const prompter = createPrompter();
    prompter.withFresh = async messages => messages;
    prompter.last_system_prompt = 'conversation prompt';
    const model = {
        model_name: 'm', constructor: { prefix: 'test' },
        sendToolRequest: async () => ['ok', []],
    };
    for (const role of ['brain', 'task', 'rp']) {
        await prompter.requestTools([], `${role} prompt`, [], null, model, role);
        assert.equal(prompter.last_system_prompt, 'conversation prompt', role);
    }
    await prompter.requestTools([], 'new conversation prompt', [], null, model, 'conversation');
    assert.equal(prompter.last_system_prompt, 'new conversation prompt');
});

test('promptConvo records the actual system prompt sent', async t => {
    tempCwd(t, 'ce-last-system-');
    const prompter = createPrompter({ use_function_calling: false });
    let sentSystem = null;
    prompter.replaceStrings = async prompt => 'rendered-system-prompt';
    prompter.chat_model = {
        sendRequest: async (_messages, system) => { sentSystem = system; return 'hello'; },
    };
    assert.equal(await prompter.promptConvo([{ role: 'user', content: 'hi' }], true), 'hello');
    assert.equal(sentSystem, 'rendered-system-prompt');
    assert.equal(prompter.last_system_prompt, sentSystem);
});

test('coder prewarms ESLint and returns null from lint on infrastructure errors', async t => {
    tempCwd(t, 'ce-coder-eslint-');
    // An invalid config makes ESLint fail as infrastructure, not code style.
    writeFileSync('eslint.config.js', "throw new Error('broken eslint config');\n");
    const warnings = t.mock.method(console, 'warn', () => {});
    const agent = {
        name: 'CoderTest',
        bot: { interrupt_code: false },
        prompter: { skill_libary: { getAllSkillDocs: async () => [] } },
    };
    const coder = new Coder(agent);
    assert.ok(coder.prewarm_promise instanceof Promise);
    await coder.prewarm_promise;
    const result = await coder._lintCode('const x = 1;\n');
    assert.equal(result, null, 'lint infrastructure failure skips the gate instead of aborting newAction');
    assert.ok(warnings.mock.calls.some(call => String(call.arguments[0]).includes('Linter infrastructure error')));
});
