// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { GPT } from '../src/models/gpt.js';
import { extractQwenFinalAnswer } from '../src/models/gpt_utils.js';
import { Qwen } from '../src/models/qwen.js';
import { sendToolRequest } from '../src/models/_tool_request.js';

test('extracts the final response after a complete Qwen thinking block', () => {
    assert.equal(
        extractQwenFinalAnswer({ content: '<think>private reasoning</think>\n\n!wait 2' }),
        '!wait 2'
    );
});

test('handles a Qwen template with an implicit opening thinking marker', () => {
    assert.equal(
        extractQwenFinalAnswer({ content: 'private reasoning</think>\n!move forward' }),
        '!move forward'
    );
});

test('does not return an unfinished thinking block', () => {
    assert.equal(extractQwenFinalAnswer({ content: '<think>unfinished reasoning' }), '');
});

test('does not fall back to a separate reasoning field when final content is empty', () => {
    assert.equal(
        extractQwenFinalAnswer({ content: '', reasoning_content: 'private reasoning' }),
        ''
    );
});

test('extracts text parts from structured content and removes thinking', () => {
    assert.equal(
        extractQwenFinalAnswer({
            content: [
                { type: 'text', text: '<think>private reasoning</think>' },
                { type: 'text', text: '!look around' }
            ]
        }),
        '!look around'
    );
});

test('leaves ordinary non-thinking content unchanged', () => {
    assert.equal(extractQwenFinalAnswer({ content: '!follow player1' }), '!follow player1');
});

async function sendQwenRequest(params) {
    const previousKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = 'test-key';
    try {
        const client = new GPT('Qwen3-8B', 'http://localhost:1234/v1', params);
        let sentRequest;
        client.openai = {
            chat: {
                completions: {
                    async create(request) {
                        sentRequest = request;
                        return {
                            choices: [{
                                finish_reason: 'stop',
                                message: { content: '<think>private reasoning</think>!wait 1' }
                            }]
                        };
                    }
                }
            }
        };
        const response = await client.sendRequest([], 'system prompt');
        return { sentRequest, response };
    } finally {
        if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
        else process.env.OPENAI_API_KEY = previousKey;
    }
}

test('does not force Qwen thinking off when no option is configured', async () => {
    const { sentRequest, response } = await sendQwenRequest(undefined);
    assert.equal(Object.hasOwn(sentRequest, 'chat_template_kwargs'), false);
    assert.equal(response, '!wait 1');
});

test('preserves an explicit Qwen thinking=true setting', async () => {
    const { sentRequest } = await sendQwenRequest({ chat_template_kwargs: { enable_thinking: true } });
    assert.deepEqual(sentRequest.chat_template_kwargs, { enable_thinking: true });
});

test('preserves an explicit Qwen thinking=false setting', async () => {
    const { sentRequest } = await sendQwenRequest({ chat_template_kwargs: { enable_thinking: false } });
    assert.deepEqual(sentRequest.chat_template_kwargs, { enable_thinking: false });
});


async function withQwenClient(run) {
    const previousKey = process.env.QWEN_API_KEY;
    process.env.QWEN_API_KEY = 'test-key';
    try {
        const client = new Qwen('Qwen3-8B', 'http://localhost:1234/v1', {});
        return await run(client);
    } finally {
        if (previousKey === undefined) delete process.env.QWEN_API_KEY;
        else process.env.QWEN_API_KEY = previousKey;
    }
}

test('default Qwen provider returns only final content, never reasoning_content', async () => {
    await withQwenClient(async client => {
        client.openai = {
            chat: { completions: { create: async () => ({ choices: [{
                finish_reason: 'stop',
                message: {
                    content: '<think>private reasoning</think>\n!wait 3',
                    reasoning_content: 'separate private reasoning'
                }
            }] }) } }
        };
        assert.equal(await client.sendRequest([], 'system prompt'), '!wait 3');
    });
});

test('default Qwen provider does not use reasoning_content when final content is empty', async () => {
    await withQwenClient(async client => {
        client.openai = {
            chat: { completions: { create: async () => ({ choices: [{
                finish_reason: 'stop',
                message: { content: '', reasoning_content: 'private reasoning' }
            }] }) } }
        };
        assert.equal(await client.sendRequest([], 'system prompt'), '');
    });
});

test('native Qwen tool path strips thinking from the content but keeps reasoning_content for continuity', async () => {
    await withQwenClient(async client => {
        client.openai = {
            chat: { completions: { create: async () => ({ choices: [{
                finish_reason: 'tool_calls',
                message: {
                    content: '<think>private reasoning</think>',
                    reasoning_content: 'separate private reasoning',
                    tool_calls: [{
                        id: 'call-1', type: 'function',
                        function: { name: 'lookAround', arguments: '{}' }
                    }]
                }
            }] }) } }
        };
        const [content, calls] = await sendToolRequest(client, [], 'system prompt', [], null, {nativeVision: true});
        // The <think> block is not an answer: the content reaching the parser is empty.
        assert.equal(content, '');
        assert.equal(calls.length, 1);
        assert.equal(calls[0].name, 'lookAround');
        // reasoning_content is internal multi-turn state, never user-facing or parsed as a command.
        // Upstream keeps it on the calls (native_vision.test.js depends on it) so a Qwen tool call can
        // carry its reasoning across turns. Stripping it would break tool continuity, so it stays.
        assert.equal(calls[0].reasoning_content, 'separate private reasoning');
    });
});

test('native Qwen tool path rejects reasoning-only output without falling back to reasoning_content', async () => {
    await withQwenClient(async client => {
        client.openai = {
            chat: { completions: { create: async () => ({ choices: [{
                finish_reason: 'stop',
                message: { content: '<think>unfinished private reasoning', reasoning_content: 'private reasoning' }
            }] }) } }
        };
        await assert.rejects(
            sendToolRequest(client, [], 'system prompt', []),
            /empty completion/
        );
    });
});
