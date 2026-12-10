import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
    ANDY_KEYS_URL,
    Andy,
    andyAPIKey,
    andyKeyWarning,
    hasAndyAPIKey,
    usesAndyAPI,
} from '../src/models/andy.js';

const RATE_LIMIT_MESSAGE = 'Anonymous limit reached (6 requests a minute, 120 a day). Create a free key at https://andy.mindcraft-ce.com/keys for 30 a minute and 2,000 a day.';

function withoutAndyKey(t) {
    const previous = process.env.ANDY_API_KEY;
    delete process.env.ANDY_API_KEY;
    t.after(() => {
        if (previous === undefined) delete process.env.ANDY_API_KEY;
        else process.env.ANDY_API_KEY = previous;
    });
}

test('andyAPIKey ignores the optional placeholder and honours a real key', t => {
    withoutAndyKey(t);
    assert.equal(andyAPIKey(), null);
    assert.equal(hasAndyAPIKey(), false);

    process.env.ANDY_API_KEY = 'optional';
    assert.equal(andyAPIKey(), null);

    process.env.ANDY_API_KEY = 'andy_test_key';
    assert.equal(andyAPIKey(), 'andy_test_key');
    assert.equal(hasAndyAPIKey(), true);
});

test('a key in the environment wins over the placeholder copied from keys.example.json', () => {
    // keys.json is read once, from the folder the bot runs in, so the check runs in a folder of its own.
    const dir = mkdtempSync(path.join(tmpdir(), 'andy-keys-'));
    writeFileSync(path.join(dir, 'keys.json'), JSON.stringify({ ANDY_API_KEY: 'optional' }));
    const andy = new URL('../src/models/andy.js', import.meta.url).href;
    const script = `const { andyAPIKey } = await import(${JSON.stringify(andy)}); console.log(JSON.stringify(andyAPIKey()));`;
    const keyIn = env => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script],
        { cwd: dir, env: { ...process.env, ...env }, encoding: 'utf8' }).trim().split('\n').at(-1));
    assert.equal(keyIn({ ANDY_API_KEY: 'andy_test_key' }), 'andy_test_key');
    assert.equal(keyIn({ ANDY_API_KEY: '' }), null);
});

test('usesAndyAPI detects the main and role model fields', () => {
    assert.equal(usesAndyAPI({ model: 'andy/auto/mindcraft' }), true);
    assert.equal(usesAndyAPI({ model: 'andy' }), true);
    assert.equal(usesAndyAPI({ model: { api: 'andy', model: 'auto' } }), true);
    assert.equal(usesAndyAPI({ brain_model: 'andy/auto/mindcraft' }), true);
    assert.equal(usesAndyAPI({ embedding: { model: 'andy/auto/mindcraft' } }), true);
    assert.equal(usesAndyAPI({ model: 'ollama/llama3.2' }), false);
    assert.equal(usesAndyAPI({ model: { api: 'openai', model: 'gpt-5.4' } }), false);
    assert.equal(usesAndyAPI({}), false);
});

test('startup warning appears only for an Andy profile without a key', t => {
    withoutAndyKey(t);
    const warning = andyKeyWarning([{ name: 'andy', model: 'andy/auto/mindcraft' }]);
    assert.ok(warning, 'expected a warning');
    assert.match(warning, /running without ANDY_API_KEY/);
    assert.match(warning, /6 requests a minute, 120 a day/);
    assert.ok(warning.includes(ANDY_KEYS_URL));
    assert.match(warning, /keys\.json/);
    assert.match(warning, /"ANDY_API_KEY"/);

    assert.equal(andyKeyWarning([{ name: 'local', model: 'ollama/llama3.2' }]), null);

    process.env.ANDY_API_KEY = 'andy_test_key';
    assert.equal(andyKeyWarning([{ name: 'andy', model: 'andy/auto/mindcraft' }]), null);
});

test('send keeps the server rate-limit message and code', async t => {
    withoutAndyKey(t);
    const provider = new Andy('auto', 'https://andy.example.test');
    t.mock.method(globalThis, 'fetch', () => new Response(JSON.stringify({
        error: { message: RATE_LIMIT_MESSAGE, type: 'andy_api_error', code: 'rate_limit_exceeded' },
    }), { status: 429, headers: { 'Content-Type': 'application/json' } }));

    await assert.rejects(provider.send(provider.chat_endpoint, { model: 'auto' }), error => {
        assert.equal(error.status, 429);
        assert.equal(error.code, 'rate_limit_exceeded');
        assert.equal(error.serverMessage, RATE_LIMIT_MESSAGE);
        assert.match(error.message, /Anonymous limit reached/);
        return true;
    });
});

test('anonymous 429 tells chat once per session while retries continue', async t => {
    withoutAndyKey(t);
    const provider = new Andy('auto', 'https://andy.example.test');
    const notices = [];
    provider.setRateLimitNotice(message => {
        notices.push(message);
        return true;
    });

    let attempts = 0;
    t.mock.method(provider, 'send', () => {
        attempts++;
        const error = new Error(`Andy API status: 429: ${RATE_LIMIT_MESSAGE}`);
        error.status = 429;
        error.code = 'rate_limit_exceeded';
        error.serverMessage = RATE_LIMIT_MESSAGE;
        throw error;
    });
    const warnings = t.mock.method(console, 'warn', () => {});
    t.mock.method(console, 'log', () => {});
    const timer = t.mock.method(globalThis, 'setTimeout', callback => {
        callback();
        return 0;
    });

    const first = await provider.sendRequest([{ role: 'user', content: 'hello' }], 'system');
    const second = await provider.sendRequest([{ role: 'user', content: 'again' }], 'system');
    timer.mock.restore();

    assert.equal(first, 'My brain disconnected, try again.');
    assert.equal(second, 'My brain disconnected, try again.');
    assert.equal(attempts, 10, 'both requests should keep the existing five retries');
    assert.equal(notices.length, 1, 'the player should hear about the limit once');
    assert.ok(notices[0].includes(ANDY_KEYS_URL));
    assert.ok(warnings.mock.calls.some(call => String(call.arguments[0]).includes(RATE_LIMIT_MESSAGE)));
});

test('a signed-in caller does not get the in-game anonymous notice', async t => {
    withoutAndyKey(t);
    process.env.ANDY_API_KEY = 'andy_test_key';
    const provider = new Andy('auto', 'https://andy.example.test');
    const notices = [];
    provider.setRateLimitNotice(message => {
        notices.push(message);
        return true;
    });
    t.mock.method(provider, 'send', () => {
        const error = new Error('Andy API status: 429: Rate limit exceeded.');
        error.status = 429;
        error.serverMessage = 'Rate limit exceeded.';
        throw error;
    });
    t.mock.method(console, 'warn', () => {});
    t.mock.method(console, 'log', () => {});
    const timer = t.mock.method(globalThis, 'setTimeout', callback => {
        callback();
        return 0;
    });

    await provider.sendRequest([{ role: 'user', content: 'hello' }], 'system');
    timer.mock.restore();
    assert.equal(notices.length, 0);
});
