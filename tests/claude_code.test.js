import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { selectAPI, createModel } from '../src/models/_model_map.js';

test('claude-code is discovered by its prefix and strips the provider from the model', () => {
    assert.deepEqual(selectAPI('claude-code/sonnet'), { model: 'sonnet', api: 'claude-code' });
    const model = createModel(selectAPI('claude-code/sonnet'));
    assert.equal(model.constructor.prefix, 'claude-code');
    assert.equal(model.model_name, 'sonnet');
    assert.equal(selectAPI({ api: 'claude-code', model: 'claude-code/opus' }).model, 'opus');
    assert.equal(createModel(selectAPI('claude-code')).model_name, null);
});

test('the profile selects claude-code/sonnet without native tools or embeddings', () => {
    const profile = JSON.parse(readFileSync(new URL('../profiles/claude_code.json', import.meta.url), 'utf8'));
    assert.equal(profile.name, 'claude_code');
    assert.equal(profile.model, 'claude-code/sonnet');
    assert.equal(profile.use_function_calling, false);
    assert.equal(profile.embedding, false);
});

test('sendRequest runs the CLI headless with tools and API keys disabled', { skip: process.platform === 'win32' && 'fake CLI is a POSIX script' }, async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-claude-code-test-'));
    const outputPath = path.join(dir, 'captured.json');
    const cliPath = path.join(dir, 'fake-claude');
    const script = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const promptIndex = args.indexOf('--system-prompt-file');
const promptFile = promptIndex >= 0 ? args[promptIndex + 1] : null;
fs.writeFileSync(process.env.FAKE_CLAUDE_OUTPUT, JSON.stringify({
    args,
    prompt: promptFile ? fs.readFileSync(promptFile, 'utf8') : null,
    stdin: fs.readFileSync(0, 'utf8'),
    env: {
        apiKey: process.env.ANTHROPIC_API_KEY ?? null,
        authToken: process.env.ANTHROPIC_AUTH_TOKEN ?? null,
        telemetry: process.env.DISABLE_TELEMETRY,
        memories: process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS,
        agentToken: process.env.MINDCRAFT_AGENT_TOKEN ?? null,
        controlToken: process.env.MINDCRAFT_CONTROL_TOKEN ?? null,
        openaiKey: process.env.OPENAI_API_KEY ?? null,
        geminiKey: process.env.GEMINI_API_KEY ?? null,
        andyKey: process.env.ANDY_API_KEY ?? null,
        home: process.env.HOME ?? null,
        path: process.env.PATH ? 'set' : null,
    },
}));
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'hello from fake' }));
`;
    writeFileSync(cliPath, script);
    chmodSync(cliPath, 0o755);
    const savedKey = process.env.ANTHROPIC_API_KEY;
    const savedToken = process.env.ANTHROPIC_AUTH_TOKEN;
    const savedOutput = process.env.FAKE_CLAUDE_OUTPUT;
    const savedEnv = Object.fromEntries([
        'MINDCRAFT_AGENT_TOKEN', 'MINDCRAFT_CONTROL_TOKEN', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'ANDY_API_KEY', 'HOME',
    ].map(key => [key, process.env[key]]));
    process.env.ANTHROPIC_API_KEY = 'must-not-leak';
    process.env.ANTHROPIC_AUTH_TOKEN = 'must-not-leak';
    process.env.MINDCRAFT_AGENT_TOKEN = 'mindserver-agent-secret';
    process.env.MINDCRAFT_CONTROL_TOKEN = 'mindserver-control-secret';
    process.env.OPENAI_API_KEY = 'openai-secret';
    process.env.GEMINI_API_KEY = 'gemini-secret';
    process.env.ANDY_API_KEY = 'andy-secret';
    process.env.HOME = savedEnv.HOME || '/tmp';
    process.env.FAKE_CLAUDE_OUTPUT = outputPath;
    try {
        const model = createModel(selectAPI({
            model: 'claude-code/sonnet',
            params: { cli_path: cliPath, effort: 'low' },
        }));
        const reply = await model.sendRequest([
            { role: 'user', content: 'Hi' },
            { role: 'assistant', content: 'Hello' },
            { role: 'user', content: 'How are you?' },
        ], 'SYSTEM PROMPT');
        assert.equal(reply, 'hello from fake');
        const captured = JSON.parse(readFileSync(outputPath, 'utf8'));
        assert.deepEqual(captured.args.slice(0, 14), [
            '--print',
            '--input-format', 'stream-json',
            '--output-format', 'stream-json',
            '--verbose',
            '--system-prompt-file', captured.args[7],
            '--tools', '',
            '--safe-mode',
            '--strict-mcp-config',
            '--disable-slash-commands',
            '--no-session-persistence',
        ]);
        assert.deepEqual(captured.args.slice(14), ['--model', 'sonnet', '--effort', 'low']);
        assert.match(captured.prompt, /^SYSTEM PROMPT/);
        assert.match(captured.prompt, /Environment/);
        assert.equal(captured.env.apiKey, null);
        assert.equal(captured.env.authToken, null);
        assert.equal(captured.env.agentToken, null);
        assert.equal(captured.env.controlToken, null);
        assert.equal(captured.env.openaiKey, null);
        assert.equal(captured.env.geminiKey, null);
        assert.equal(captured.env.andyKey, null);
        assert.equal(captured.env.home, process.env.HOME);
        assert.equal(captured.env.path, 'set');
        assert.equal(captured.env.telemetry, '1');
        assert.equal(captured.env.memories, '1');
        const stdin = JSON.parse(captured.stdin);
        assert.equal(stdin.type, 'user');
        assert.equal(stdin.message.role, 'user');
        assert.match(stdin.message.content[0].text, /<turn role="user">/);
        assert.match(stdin.message.content[0].text, /How are you\?/);
    } finally {
        if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
        else process.env.ANTHROPIC_API_KEY = savedKey;
        if (savedToken === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN;
        else process.env.ANTHROPIC_AUTH_TOKEN = savedToken;
        if (savedOutput === undefined) delete process.env.FAKE_CLAUDE_OUTPUT;
        else process.env.FAKE_CLAUDE_OUTPUT = savedOutput;
        for (const [key, value] of Object.entries(savedEnv)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        rmSync(dir, { recursive: true, force: true });
    }
});

test('embed is unsupported', async () => {
    const model = createModel(selectAPI('claude-code/sonnet'));
    await assert.rejects(() => model.embed('text'), /Embeddings are not supported/);
});
