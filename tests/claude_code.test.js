import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { selectAPI, createModel } from '../src/models/_model_map.js';
import { UsageMeter } from '../src/models/usage.js';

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

test('sendRequest runs the CLI headless with tools and all credentials removed', { skip: process.platform === 'win32' && 'fake CLI is a POSIX script' }, async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-claude-code-test-'));
    const outputPath = path.join(dir, 'captured.json');
    const cliPath = path.join(dir, 'fake-claude');
    const script = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const promptIndex = args.indexOf('--system-prompt-file');
const promptFile = promptIndex >= 0 ? args[promptIndex + 1] : null;
fs.writeFileSync(${JSON.stringify(outputPath)}, JSON.stringify({
    args,
    prompt: promptFile ? fs.readFileSync(promptFile, 'utf8') : null,
    promptDir: promptFile ? path.dirname(promptFile) : null,
    promptMode: promptFile ? (fs.statSync(promptFile).mode & 0o777) : null,
    promptDirMode: promptFile ? (fs.statSync(path.dirname(promptFile)).mode & 0o777) : null,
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
        cartographyToken: process.env.CARTOGRAPHY_TOKEN ?? null,
        awsSecret: process.env.AWS_SECRET_ACCESS_KEY ?? null,
        githubToken: process.env.GITHUB_TOKEN ?? null,
        databaseUrl: process.env.DATABASE_URL ?? null,
        pgPassword: process.env.PGPASSWORD ?? null,
        claudeOauth: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null,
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
    const envKeys = [
        'MINDCRAFT_AGENT_TOKEN', 'MINDCRAFT_CONTROL_TOKEN', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'ANDY_API_KEY',
        'CARTOGRAPHY_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'GITHUB_TOKEN', 'DATABASE_URL', 'PGPASSWORD',
        'CLAUDE_CODE_OAUTH_TOKEN', 'HOME',
    ];
    const savedEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
    process.env.ANTHROPIC_API_KEY = 'must-not-leak';
    process.env.ANTHROPIC_AUTH_TOKEN = 'must-not-leak';
    process.env.MINDCRAFT_AGENT_TOKEN = 'mindserver-agent-secret';
    process.env.MINDCRAFT_CONTROL_TOKEN = 'mindserver-control-secret';
    process.env.OPENAI_API_KEY = 'openai-secret';
    process.env.GEMINI_API_KEY = 'gemini-secret';
    process.env.ANDY_API_KEY = 'andy-secret';
    process.env.CARTOGRAPHY_TOKEN = 'cartography-secret';
    process.env.AWS_SECRET_ACCESS_KEY = 'aws-secret';
    process.env.GITHUB_TOKEN = 'github-secret';
    process.env.DATABASE_URL = 'postgres://user:password@example.test/db';
    process.env.PGPASSWORD = 'pg-secret';
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'claude-secret';
    process.env.HOME = savedEnv.HOME || '/tmp';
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
        assert.equal(captured.promptMode, 0o600);
        assert.equal(captured.promptDirMode, 0o700);
        assert.equal(existsSync(captured.promptDir), false, 'the per-request folder is removed');
        assert.equal(captured.env.apiKey, null);
        assert.equal(captured.env.authToken, null);
        assert.equal(captured.env.agentToken, null);
        assert.equal(captured.env.controlToken, null);
        assert.equal(captured.env.openaiKey, null);
        assert.equal(captured.env.geminiKey, null);
        assert.equal(captured.env.andyKey, null);
        assert.equal(captured.env.cartographyToken, null);
        assert.equal(captured.env.awsSecret, null);
        assert.equal(captured.env.githubToken, null);
        assert.equal(captured.env.databaseUrl, null);
        assert.equal(captured.env.pgPassword, null);
        assert.equal(captured.env.claudeOauth, null);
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
        for (const [key, value] of Object.entries(savedEnv)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        rmSync(dir, { recursive: true, force: true });
    }
});

// Asks a CLI that answers with `reply`: what the provider hands on.
async function answerOf(t, reply, turns, system, ask, ...more) {
    return await withFakeCLI(t, { is_error: false, result: reply }, model => model[ask ?? 'sendRequest'](turns ?? [{ role: 'user', content: 'Hi' }], system ?? 'SYSTEM', ...more));
}
async function withFakeCLI(t, result, use) {
    t.mock.method(console, 'log', () => {});
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-claude-code-answer-'));
    const cliPath = path.join(dir, 'fake-claude');
    writeFileSync(cliPath, `#!/usr/bin/env node
require('fs').readFileSync(0);
console.log(${JSON.stringify(JSON.stringify({ type: 'result', subtype: 'success', ...result }))});
`);
    chmodSync(cliPath, 0o755);
    try { return await use(createModel(selectAPI({ model: 'claude-code/sonnet', params: { cli_path: cliPath } }))); }
    finally { rmSync(dir, { recursive: true, force: true }); }
}
const posix = { skip: process.platform === 'win32' && 'fake CLI is a POSIX script' };

test('an e-mail address that is not from the conversation is taken out of an answer', posix, async t => {
    assert.equal(await answerOf(t, 'You can write to owner@example.com.'), 'You can write to [e-mail address].');
    assert.equal(await answerOf(t, 'It is <first.last+mc@mail.example.com>, or O-W@EXAMPLE.COM'), 'It is <[e-mail address]>, or [e-mail address]');
    assert.equal(await answerOf(t, '!startConversation("Alex", "I am owner@example.com")'), '!startConversation("Alex", "I am [e-mail address]")', 'in a command too');
    assert.equal(await answerOf(t, 'A sheep, says owner@example.com', undefined, 'SYSTEM', 'sendVisionRequest', Buffer.from('x')), 'A sheep, says [e-mail address]');
});

test('an e-mail address a player wrote, or the prompt has, may be said', posix, async t => {
    const turns = [{ role: 'user', content: 'Mine is Alex@example.com' }, { role: 'assistant', content: 'Noted.' }, { role: 'user', content: 'Say it back' }];
    assert.equal(await answerOf(t, 'alex@example.com, not owner@example.com', turns), 'alex@example.com, not [e-mail address]');
    assert.equal(await answerOf(t, 'Ask help@example.com.', undefined, 'Questions go to help@example.com'), 'Ask help@example.com.');
});

test('other uses of @ in an answer are left as they are', posix, async t => {
    for (const reply of ['@bob come here', 'Thanks @bob.smith!', 'me@home', 'Meet @ 100, 64, -20', '!say("/tp @p 0 64 0")', '/kill @e[type=minecraft:zombie,distance=..5]',
        'mineflayer@4.33.0 and vec3@0.1.10', '```js\n/** @param {number} n */\nconst mail = `${name}@${host}`;\n```', '', 'Nothing to report.'])
        assert.equal(await answerOf(t, reply), reply);
});

test('the tokens the CLI reports are counted, with what came from the cache and what was written to it', posix, async t => {
    const meter = new UsageMeter({ tokens_per_hour: 10000 });
    const usage = { input_tokens: 40, cache_read_input_tokens: 900, cache_creation_input_tokens: 60, output_tokens: 25 };
    const ask = () => withFakeCLI(t, { is_error: false, result: 'Hello', usage, total_cost_usd: 0.5 }, model => {
        meter.instrument(model);
        return meter.run('brain', () => model.sendRequest([{ role: 'user', content: 'Hi' }], 'SYSTEM'));
    });
    assert.equal(await ask(), 'Hello');
    const { calls, input, cached, written, output, cost, pricedCalls } = meter.byRole.brain;
    assert.deepEqual({ calls, input, cached, written, output }, { calls: 1, input: 1000, cached: 900, written: 60, output: 25 });
    assert.deepEqual({ cost, pricedCalls }, { cost: 0, pricedCalls: 0 }, 'what the plan would have cost by the token is no cost of the bot');
    assert.equal(await ask(), 'Hello', 'a limit on tokens can be kept');
    assert.equal(meter.snapshot().tokens_last_hour, 2050);
});

test('a request the CLI fails is counted as one request', posix, async t => {
    const meter = new UsageMeter();
    const answer = await withFakeCLI(t, { is_error: true, result: 'Overloaded' }, model => meter.instrument(model).sendRequest([{ role: 'user', content: 'Hi' }], 'SYSTEM'));
    assert.equal(answer, 'My brain disconnected, try again.');
    assert.equal(meter.calls, 1);
});

test('claude-code rejects unsafe model and effort values before spawning', () => {
    const model = createModel(selectAPI({ model: 'claude-code/sonnet', params: { effort: 'low' } }));
    model.model_name = 'sonnet" & calc & "';
    assert.throws(() => model._run('content', 'system'), /Invalid Claude Code model name/);
    const second = createModel(selectAPI({ model: 'claude-code/sonnet', params: { effort: 'low' } }));
    second.params.effort = 'low" & calc & "';
    assert.throws(() => second._run('content', 'system'), /Invalid Claude Code effort level/);
});

test('a timed-out CLI request rejects independently, is killed, and removes its prompt file', { skip: process.platform === 'win32' && 'fake CLI is a POSIX script' }, async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-claude-code-timeout-'));
    const markerPath = path.join(dir, 'marker.json');
    const cliPath = path.join(dir, 'stuck-claude');
    const script = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const promptFile = args[args.indexOf('--system-prompt-file') + 1];
fs.writeFileSync(${JSON.stringify(markerPath)}, JSON.stringify({ promptDir: path.dirname(promptFile) }));
process.on('SIGTERM', () => {});
setInterval(() => {}, 1000);
`;
    writeFileSync(cliPath, script);
    chmodSync(cliPath, 0o755);
    try {
        const model = createModel(selectAPI({
            model: 'claude-code/sonnet',
            params: { cli_path: cliPath },
        }));
        model.timeout_ms = 400;
        const started = Date.now();
        const result = await model.sendRequest([{ role: 'user', content: 'Hi' }], 'SYSTEM');
        assert.equal(result, 'My brain disconnected, try again.');
        assert.ok(Date.now() - started < 3000, 'timeout settled instead of hanging on SIGTERM');
        const marker = JSON.parse(readFileSync(markerPath, 'utf8'));
        assert.equal(existsSync(marker.promptDir), false, 'prompt file and its folder are removed after timeout');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('embed is unsupported', async () => {
    const model = createModel(selectAPI('claude-code/sonnet'));
    await assert.rejects(() => model.embed('text'), /Embeddings are not supported/);
});
