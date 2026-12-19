import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import rootSettings from '../settings.js';
import settings, { setSettings } from '../src/agent/settings.js';
import { sendToolRequest } from '../src/models/_tool_request.js';
import { ANDY_API_URL, Andy } from '../src/models/andy.js';

const header = 'X-Mindcraft-Data-Log';

function captureRequests(t) {
    const requests = [];
    const previous = { ...settings };
    t.after(() => setSettings(previous));
    t.mock.method(globalThis, 'fetch', async request => {
        requests.push(request);
        const payload = new URL(request.url).pathname.endsWith('/embeddings')
            ? { data: [{ index: 0, embedding: [1] }] }
            : { choices: [{ finish_reason: 'stop', message: { content: 'A tree.' } }] };
        return Response.json(payload);
    });
    return requests;
}

test('Andy data sharing defaults to off in headless settings and the MindServer UI', () => {
    const spec = JSON.parse(readFileSync(new URL('../src/mindcraft/public/settings_spec.json', import.meta.url)));
    assert.equal(rootSettings.andy_data_sharing, false);
    assert.equal(spec.andy_data_sharing.type, 'boolean');
    assert.equal(spec.andy_data_sharing.default, false);
    assert.equal(spec.andy_data_sharing.show_description, true);
    assert.match(spec.andy_data_sharing.description, /without an Andy API key are always kept/);
});

test('only an explicit opt-in sends the Andy data log header', async t => {
    const requests = captureRequests(t);
    const andy = new Andy('auto');
    for (const preference of [{}, {andy_data_sharing: false}, {andy_data_sharing: 'true'}]) {
        setSettings(preference);
        await andy.sendRequest([], 'Hello');
    }
    assert.equal(requests.length, 3);
    assert.ok(requests.every(request => !request.headers.has(header)));
    assert.ok(requests.every(request => request.redirect === 'follow'));
});

test('Andy opt-in covers legacy chat, native tools, vision and embeddings without following redirects', async t => {
    const requests = captureRequests(t);
    const andy = new Andy('auto');
    setSettings({andy_data_sharing: true});

    await andy.sendRequest([], 'Hello');
    await sendToolRequest(andy, [{role: 'user', content: 'Hello'}], 'Hello');
    await andy.sendVisionRequest([], 'What is visible?', Buffer.from('fixture'));
    assert.deepEqual(await andy.embed('Hello'), [1]);

    assert.deepEqual(requests.map(request => request.url), [
        `${ANDY_API_URL}/api/v1/chat/completions`,
        `${ANDY_API_URL}/api/v1/chat/completions`,
        `${ANDY_API_URL}/api/v1/chat/completions`,
        `${ANDY_API_URL}/api/v1/embeddings`,
    ]);
    assert.ok(requests.every(request => request.headers.get(header) === 'allowed'));
    assert.ok(requests.every(request => request.redirect === 'error'));
});

test('Andy-compatible URLs outside the official HTTPS origin never receive the opt-in', async t => {
    const requests = captureRequests(t);
    setSettings({andy_data_sharing: true});
    for (const url of [
        'https://andy.example.test',
        'https://andy.mindcraft-ce.com.example.test',
        'http://andy.mindcraft-ce.com',
        'https://andy.mindcraft-ce.com:8443',
    ]) {
        await new Andy('auto', url).sendRequest([], 'Hello');
    }
    assert.equal(requests.length, 4);
    assert.ok(requests.every(request => !request.headers.has(header)));
    assert.ok(requests.every(request => request.redirect === 'follow'));
});
