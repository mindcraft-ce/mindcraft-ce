// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { CodeAgent } from '../src/agent/agents/code.js';
import { setSettings } from '../src/agent/settings.js';

// A cancelled generation (the action was aborted) must not be retried: the abort is
// terminal for this request, so generateAugment returns null after a single attempt
// rather than burning the remaining attempts on a request that is already dead.
test('a cancelled generation stops retrying and returns null', async () => {
    setSettings({ building_tools: true, allow_insecure_coding: true });

    let requests = 0;
    const agent = {
        bot: { interrupt_code: false },
        prompter: {
            code_model: 'test-model',
            requestTools: () => {
                requests++;
                const err = new Error('The operation was aborted');
                err.name = 'AbortError';
                return Promise.reject(err);
            },
        },
    };

    const result = await new CodeAgent(agent).generateAugment({
        augment_name: 'probe',
        description: 'a probe augment',
        parameters: [],
        task_context: 'test',
    });

    assert.equal(result, null);
    assert.equal(requests, 1, 'a cancelled request is not retried');
});

test('an error coded as cancelled also stops retrying', async () => {
    setSettings({ building_tools: true, allow_insecure_coding: true });

    let requests = 0;
    const agent = {
        bot: { interrupt_code: false },
        prompter: {
            code_model: 'test-model',
            requestTools: () => {
                requests++;
                const err = new Error('cancelled');
                err.code = 'cancelled';
                return Promise.reject(err);
            },
        },
    };

    const result = await new CodeAgent(agent).generateAugment({
        augment_name: 'probe2',
        description: 'another probe',
        parameters: [],
        task_context: 'test',
    });

    assert.equal(result, null);
    assert.equal(requests, 1);
});

test("a plain Request cancelled error (the prompter's cancellation) also stops retrying", async () => {
    // The prompter rejects with a bare new Error('Request cancelled') — no .code, no
    // .name — so the code/name checks alone miss it. The message pattern catches it.
    setSettings({ building_tools: true, allow_insecure_coding: true });

    let requests = 0;
    const agent = {
        bot: { interrupt_code: false },
        prompter: {
            code_model: 'test-model',
            requestTools: () => {
                requests++;
                return Promise.reject(new Error('Request cancelled'));
            },
        },
    };

    const result = await new CodeAgent(agent).generateAugment({
        augment_name: 'probe_cancel',
        description: 'cancel-by-message probe',
        parameters: [],
        task_context: 'test',
    });

    assert.equal(result, null);
    assert.equal(requests, 1, 'a cancellation by message is not retried');
});

test('an ordinary error still retries up to the attempt limit', async () => {
    setSettings({ building_tools: true, allow_insecure_coding: true });

    let requests = 0;
    const agent = {
        bot: { interrupt_code: false },
        prompter: {
            code_model: 'test-model',
            requestTools: () => {
                requests++;
                return Promise.reject(new Error('transient network blip'));
            },
        },
    };

    const result = await new CodeAgent(agent).generateAugment({
        augment_name: 'probe3',
        description: 'retry probe',
        parameters: [],
        task_context: 'test',
    });

    assert.equal(result, null);
    assert.equal(requests, 3, 'ordinary failures still use all attempts');
});
