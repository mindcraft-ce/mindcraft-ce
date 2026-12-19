// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

process.env.OPENAI_API_KEY ??= 'test-key-not-used';
const { VLLM } = await import('../src/models/vllm.js');

// Two latent bugs kept the vllm provider unusable:
//  1. the OpenAI client was built with an empty apiKey, which the SDK rejects at
//     construction ("Missing credentials") — the provider could not even be instantiated;
//  2. saveToFile used path/fs/__dirname without importing them, so it would throw
//     "path is not defined" the moment anyone enabled logging.
// This checks the provider constructs and that saveToFile resolves its dependencies and
// writes the log.
test('vllm constructs and saveToFile writes the log', async () => {
    const model = new VLLM('test-model', 'http://127.0.0.1:1/v1');
    assert.ok(model.vllm, 'the OpenAI client is built');
    model.agent = { name: 'vllm-savefile-test' };

    await model.saveToFile('probe.log', 'hello from the test');

    const logPath = path.resolve('bots/vllm-savefile-test/logs/probe.log');
    assert.ok(existsSync(logPath), 'the log file is written');
    assert.match(readFileSync(logPath, 'utf8'), /hello from the test/);

    rmSync(path.resolve('bots/vllm-savefile-test'), { recursive: true, force: true });
});
