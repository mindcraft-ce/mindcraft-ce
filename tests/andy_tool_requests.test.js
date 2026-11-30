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
