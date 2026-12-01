import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sendToolRequest } from '../src/models/_tool_request.js';
import { Andy } from '../src/models/andy.js';

test('cancelling an Andy native request aborts its HTTP transport', async t => {
    const provider = new Andy('auto', 'https://andy.example.test');
    const controller = new AbortController();
    const reason = new Error('Request cancelled');
    t.mock.method(globalThis, 'fetch', async request => {
        assert.equal(request.url, 'https://andy.example.test/api/v1/chat/completions');
        controller.abort(reason);
        assert.equal(request.signal.aborted, true);
        throw request.signal.reason;
    });

    await assert.rejects(
        sendToolRequest(provider, [{ role: 'user', content: 'hello' }], 'system', [], null, { signal: controller.signal }),
        error => error === reason
    );
});

test('a text answer with "tool_calls": null is a normal reply, not an invalid tool call list', async t => {
    const provider = new Andy('auto', 'https://andy.example.test');
    t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: "I'm here, Steve.", tool_calls: null, refusal: null } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const [text, calls] = await sendToolRequest(provider, [{ role: 'user', content: 'andy, come here' }], 'system', [], null, {});
    assert.equal(text, "I'm here, Steve.");
    assert.deepEqual(calls, []);
});
