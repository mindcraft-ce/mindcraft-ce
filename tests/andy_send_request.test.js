import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Andy } from '../src/models/andy.js';
import { withoutThinking } from '../src/models/thinking.js';

test('cancelling an in-flight Andy sendRequest propagates abort without retrying', async t => {
    const provider = new Andy('auto', 'https://andy.example.test');
    const controller = new AbortController();
    const reason = new Error('Turn cancelled');
    let calls = 0;
    t.mock.method(provider, 'send', (_endpoint, _body, { signal } = {}) => {
        calls++;
        controller.abort(reason);
        assert.equal(signal?.aborted, true);
        return Promise.reject(signal.reason);
    });
    t.mock.method(console, 'log', () => {});

    await assert.rejects(
        provider.sendRequest([{ role: 'user', content: 'hello' }], 'system', controller.signal),
        error => error === reason
    );
    assert.equal(calls, 1);
});

test('cancelling Andy sendRequest during retry backoff aborts the wait immediately', { timeout: 30_000 }, async t => {
    // The backoff never runs out by itself, so only the cancel can end it, however slow the machine is.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const provider = new Andy('auto', 'https://andy.example.test');
    const controller = new AbortController();
    const reason = new Error('Cancelled during backoff');
    let calls = 0;
    t.mock.method(provider, 'send', () => {
        calls++;
        const err = new Error('Andy API status: 503');
        err.status = 503;
        setImmediate(() => controller.abort(reason));
        return Promise.reject(err);
    });
    t.mock.method(console, 'log', () => {});

    await assert.rejects(
        provider.sendRequest([{ role: 'user', content: 'hello' }], 'system', controller.signal),
        error => error === reason
    );
    assert.equal(calls, 1);
});

test('Andy takes prefilled reasoning that closes with </think> without an opening <think> tag as finished', async t => {
    const provider = new Andy('auto', 'https://andy.example.test');
    t.mock.method(provider, 'send', () => Promise.resolve({
        choices: [{ message: { content: 'internal plan !newAction\n</think>\nHello Steve!' } }],
    }));
    t.mock.method(console, 'log', () => {});

    const reply = await provider.sendRequest([{ role: 'user', content: 'hi' }], 'system');
    assert.equal(withoutThinking(reply), 'Hello Steve!');

    const visionReply = await provider.sendVisionRequest(
        [{ role: 'user', content: 'what is ahead?' }],
        'describe view',
        Buffer.from('fake-jpeg')
    );
    assert.equal(withoutThinking(visionReply), 'Hello Steve!');
});

test('Andy takes leading prefilled reasoning as finished when a full <think>...</think> block follows', async t => {
    const provider = new Andy('auto', 'https://andy.example.test');
    const replies = [
        'plan</think>Hi! <think>ok</think>',
        'plan</think>respond',
        'plan</think>An oak tree. <think>extra</think>',
    ];
    let idx = 0;
    t.mock.method(provider, 'send', () => Promise.resolve({
        choices: [{ message: { content: replies[idx++] } }],
    }));
    t.mock.method(console, 'log', () => {});

    const chatReply = await provider.sendRequest([{ role: 'user', content: 'hi' }], 'system');
    assert.equal(withoutThinking(chatReply), 'Hi!');

    const respondDecision = await provider.sendRequest([{ role: 'user', content: 'should respond?' }], 'system');
    assert.equal(withoutThinking(respondDecision), 'respond');

    const visionReply = await provider.sendVisionRequest(
        [{ role: 'user', content: 'look' }],
        'describe view',
        Buffer.from('fake-jpeg')
    );
    assert.equal(withoutThinking(visionReply), 'An oak tree.');
});

test('Andy retries when leading prefilled reasoning is followed by an unclosed <think> tag', async t => {
    const provider = new Andy('auto', 'https://andy.example.test');
    let calls = 0;
    t.mock.method(provider, 'send', () => {
        calls++;
        return Promise.resolve({
            choices: [{ message: { content: 'plan</think>Hi! <think>unclosed' } }],
        });
    });
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});

    const reply = await provider.sendRequest([{ role: 'user', content: 'hi' }], 'system');
    assert.equal(calls, 5);
    assert.equal(reply, 'I thought too hard, sorry, try again.');
});

test('Andy vision rejects an unfinished or reasoning-only description', async t => {
    const provider = new Andy('auto', 'https://andy.example.test');
    const replies = ['An oak tree. <think>unfinished', '<think>reasoning only</think>'];
    t.mock.method(provider, 'send', async () => ({
        choices: [{ message: { content: replies.shift() } }],
    }));

    for (let attempt = 0; attempt < 2; attempt++) {
        await assert.rejects(
            provider.sendVisionRequest([], 'describe view', Buffer.from('fake-jpeg')),
            /no complete description/
        );
    }
});

test('Andy discards a reply that resolves after cancellation', async t => {
    const provider = new Andy('auto', 'https://andy.example.test');
    const text = new AbortController();
    const vision = new AbortController();
    const controllers = new Map([[text.signal, text], [vision.signal, vision]]);
    t.mock.method(console, 'log', () => {});
    t.mock.method(provider, 'send', async (_endpoint, _body, { signal }) => {
        controllers.get(signal).abort();
        return { choices: [{ message: { content: 'Late response' } }] };
    });

    await assert.rejects(provider.sendRequest([], 'system', text.signal), { name: 'AbortError' });
    await assert.rejects(
        provider.sendVisionRequest([], 'describe view', Buffer.from('fake-jpeg'), vision.signal),
        { name: 'AbortError' }
    );
});

test('Andy returns the fallback message instead of raw thoughts after five unclosed <think> attempts', async t => {
    const provider = new Andy('auto', 'https://andy.example.test');
    let calls = 0;
    t.mock.method(provider, 'send', () => {
        calls++;
        return Promise.resolve({
            choices: [{ message: { content: '<think>still reasoning without closing tag' } }],
        });
    });
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});

    const reply = await provider.sendRequest([{ role: 'user', content: 'hi' }], 'system');
    assert.equal(calls, 5);
    assert.equal(reply, 'I thought too hard, sorry, try again.');
});

test('Andy sendRequest retries rejections with undefined, null, or primitive errors without throwing TypeError', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const provider = new Andy('auto', 'https://andy.example.test');
    const rejections = [undefined, null, 'boom'];
    let calls = 0;
    t.mock.method(provider, 'send', () => {
        calls++;
        if (calls <= rejections.length) {
            return Promise.reject(rejections[calls - 1]);
        }
        return Promise.resolve({
            choices: [{ message: { content: 'Recovered reply' } }],
        });
    });
    t.mock.method(console, 'log', () => {});

    const pending = provider.sendRequest([{ role: 'user', content: 'hi' }], 'system');
    for (const delay of [1000, 2000, 4000]) {
        await Promise.resolve();
        await Promise.resolve();
        t.mock.timers.tick(delay);
    }

    const reply = await pending;
    assert.equal(calls, 4);
    assert.equal(reply, 'Recovered reply');
});

test('Andy sendRequest rethrows budget_* errors without retrying or masking them', async t => {
    const provider = new Andy('auto', 'https://andy.example.test');
    let calls = 0;
    t.mock.method(provider, 'send', () => {
        calls++;
        if (calls === 1) {
            return Promise.resolve({
                choices: [{ message: { content: '<think>partial thought' } }],
            });
        }
        return Promise.reject(Object.assign(new Error('Model usage budget reached'), { code: 'budget_exhausted' }));
    });
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});

    await assert.rejects(
        provider.sendRequest([{ role: 'user', content: 'hi' }], 'system'),
        error => error?.code === 'budget_exhausted'
    );
    assert.equal(calls, 2);
});
