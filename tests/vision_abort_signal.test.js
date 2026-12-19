// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';

// The prompter passes an abort signal to sendVisionRequest so a timed-out or cancelled
// vision request stops hitting the provider API. The provider must forward it to its SDK
// (anthropic's messages.create options, google-genai's config.abortSignal); dropping it
// leaves the request running in the background after the caller has given up.

process.env.ANTHROPIC_API_KEY ??= 'test-key-not-used';
process.env.GEMINI_API_KEY ??= 'test-key-not-used';
const { Claude } = await import('../src/models/claude.js');
const { Gemini } = await import('../src/models/gemini.js');

const text = value => ({ content: [{ type: 'text', text: value }], stop_reason: 'end_turn' });

test('Claude forwards the abort signal to the anthropic SDK', async () => {
    const model = new Claude('claude-test', null, {});
    let seenOptions;
    model.anthropic = { messages: { create: (pack, options) => {
        seenOptions = options;
        return Promise.resolve(text('ok'));
    } } };
    const controller = new AbortController();
    await model.sendRequest([{ role: 'user', content: 'hi' }], 'SYSTEM', null, { signal: controller.signal });
    assert.ok(seenOptions, 'options passed to messages.create');
    assert.equal(seenOptions.signal, controller.signal, 'the signal is forwarded');
});

test('Claude rethrows the abort reason when the SDK call is cancelled', async () => {
    const model = new Claude('claude-test', null, {});
    // A cancelled request makes the SDK reject; the provider must not swallow that into
    // the generic "brain disconnected" reply — the caller needs to see the abort.
    model.anthropic = { messages: { create: () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        return Promise.reject(err);
    } } };
    const controller = new AbortController();
    await assert.rejects(
        model.sendRequest([{ role: 'user', content: 'hi' }], 'SYSTEM', null, { signal: controller.signal }),
        /aborted/i,
    );
});

test('Claude sends no options when there is no signal', async () => {
    const model = new Claude('claude-test', null, {});
    let seenOptions = 'sent';
    model.anthropic = { messages: { create: (pack, options) => {
        seenOptions = options;
        return Promise.resolve(text('ok'));
    } } };
    await model.sendRequest([{ role: 'user', content: 'hi' }], 'SYSTEM');
    assert.equal(seenOptions, undefined, 'no options object when no signal');
});

test('Gemini forwards the abort signal into the generate config', async () => {
    const model = new Gemini('gemini-test', null, {});
    let seenConfig;
    model.genAI = { models: { generateContent: params => {
        seenConfig = params.config;
        return Promise.resolve({ text: Promise.resolve('ok') });
    } } };
    const controller = new AbortController();
    await model.sendRequest([{ role: 'user', content: 'hi' }], 'SYSTEM', null, { signal: controller.signal });
    assert.equal(seenConfig?.abortSignal, controller.signal, 'abortSignal is in the config');
});

test('Gemini vision forwards the abort signal into the generate config', async () => {
    const model = new Gemini('gemini-test', null, {});
    let seenConfig;
    model.genAI = { models: { generateContent: params => {
        seenConfig = params.config;
        return Promise.resolve({ text: Promise.resolve('ok') });
    } } };
    const controller = new AbortController();
    await model.sendVisionRequest([{ role: 'user', content: 'hi' }], 'SYSTEM', Buffer.from('img'), { signal: controller.signal });
    assert.equal(seenConfig?.abortSignal, controller.signal, 'abortSignal is forwarded for vision too');
});
