// Prompt code-task extraction, recorded system prompts, and the coder's ESLint prewarm/fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Prompter } from '../src/models/prompter.js';
import { setSettings } from '../src/agent/settings.js';
import { Coder } from '../src/agent/coder.js';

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
