import test from 'node:test';
import assert from 'node:assert/strict';
import { strictFormat } from '../src/utils/text.js';

process.env.ANTHROPIC_API_KEY ??= 'test-key-not-used';
process.env.OPENAI_API_KEY ??= 'test-key-not-used';
process.env.OPENROUTER_API_KEY ??= 'test-key-not-used';

const { Claude } = await import('../src/models/claude.js');
const { GPT } = await import('../src/models/gpt.js');
const { OpenRouter } = await import('../src/models/openrouter.js');

test('strictFormat preserves multimodal content arrays when combining consecutive user turns', () => {
    const imageBlock = {
        type: 'image',
        source: { type: 'base64', media_type: 'image/jpeg', data: 'ZmFrZQ==' }
    };
    const original = [
        { role: 'user', content: 'Steve: what is in front of you?' },
        {
            role: 'user',
            content: [
                { type: 'text', text: 'Describe the view.' },
                imageBlock,
            ]
        }
    ];
    const snapshot = structuredClone(original);

    const formatted = strictFormat(original);
    assert.equal(formatted.length, 1);
    assert.equal(formatted[0].role, 'user');
    assert.ok(Array.isArray(formatted[0].content), 'merged content should stay a multimodal array');
    assert.deepEqual(formatted[0].content, [
        { type: 'text', text: 'Steve: what is in front of you?' },
        { type: 'text', text: 'Describe the view.' },
        imageBlock,
    ]);
    assert.notEqual(formatted[0].content, original[1].content, 'caller parts array must not be reused directly');
    assert.notEqual(formatted[0].content[2], imageBlock, 'part wrapper should be shallow-copied');
    assert.equal(formatted[0].content[2].source, imageBlock.source, 'nested image payload should not be deep-copied');
    assert.deepEqual(original, snapshot, 'caller turns must not be mutated');
});

test('strictFormat skips empty or whitespace-only turns when merging into multimodal parts', () => {
    const imageBlock = {
        type: 'image',
        source: { type: 'base64', media_type: 'image/jpeg', data: 'ZmFrZQ==' }
    };
    const formatted = strictFormat([
        { role: 'user', content: '   \n\t  ' },
        {
            role: 'user',
            content: [
                { type: 'text', text: 'Describe the view.' },
                { type: 'text', text: ' \t\n ' },
                imageBlock,
            ]
        },
        { role: 'user', content: '' },
    ]);

    assert.equal(formatted.length, 1);
    assert.deepEqual(formatted[0].content, [
        { type: 'text', text: 'Describe the view.' },
        imageBlock,
    ]);
    assert.ok(
        !formatted[0].content.some(part => part.type === 'text' && part.text.trim() === ''),
        'empty text blocks must not be emitted'
    );
});

test('Claude.sendVisionRequest keeps the image block after a user or system turn', async () => {
    const model = new Claude('claude-sonnet-4-6');
    let sent = null;
    model.anthropic = {
        messages: {
            create: (pack) => {
                sent = structuredClone(pack);
                return Promise.resolve({
                    content: [{ type: 'text', text: 'An oak tree.' }],
                    stop_reason: 'end_turn',
                });
            }
        }
    };

    const reply = await model.sendVisionRequest(
        [{ role: 'user', content: 'Steve: look ahead' }],
        'Describe what you see.',
        Buffer.from('jpeg-bytes')
    );

    assert.equal(reply, 'An oak tree.');
    assert.equal(sent.messages.length, 1);
    assert.equal(sent.messages[0].role, 'user');
    assert.ok(Array.isArray(sent.messages[0].content));
    assert.deepEqual(sent.messages[0].content, [
        { type: 'text', text: 'Steve: look ahead' },
        { type: 'text', text: 'Describe what you see.' },
        {
            type: 'image',
            source: {
                type: 'base64',
                media_type: 'image/jpeg',
                data: Buffer.from('jpeg-bytes').toString('base64'),
            }
        }
    ]);

    await model.sendVisionRequest(
        [{ role: 'user', content: '   ' }],
        'Describe what you see.',
        Buffer.from('jpeg-bytes')
    );
    assert.deepEqual(sent.messages[0].content, [
        { type: 'text', text: 'Describe what you see.' },
        {
            type: 'image',
            source: {
                type: 'base64',
                media_type: 'image/jpeg',
                data: Buffer.from('jpeg-bytes').toString('base64'),
            }
        }
    ]);
});

test('OpenRouter.sendVisionRequest preserves image_url blocks when system message merges into user turn', async () => {
    const model = new OpenRouter('openai/gpt-4o');
    let sent = null;
    model.openai = {
        chat: {
            completions: {
                create: (pack) => {
                    sent = structuredClone(pack);
                    return Promise.resolve({
                        choices: [{ finish_reason: 'stop', message: { content: 'A stone wall.' } }]
                    });
                }
            }
        }
    };

    const reply = await model.sendVisionRequest([], 'Describe the screenshot.', Buffer.from('wall'));
    assert.equal(reply, 'A stone wall.');
    assert.equal(sent.messages.length, 1);
    assert.ok(Array.isArray(sent.messages[0].content));
    assert.deepEqual(sent.messages[0].content, [
        { type: 'text', text: 'SYSTEM: Describe the screenshot.' },
        { type: 'text', text: 'Describe the screenshot.' },
        {
            type: 'image_url',
            image_url: {
                url: `data:image/jpeg;base64,${Buffer.from('wall').toString('base64')}`
            }
        }
    ]);
});

test('GPT.sendVisionRequest preserves image parts on both Responses API and custom OpenAI-compatible URLs', async () => {
    const buf = Buffer.from('scene');
    const expectedUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;

    const responsesModel = new GPT('gpt-4.1-mini');
    let responsesPack = null;
    responsesModel.openai = {
        responses: {
            create: (pack) => {
                responsesPack = structuredClone(pack);
                return Promise.resolve({ output_text: 'A village.***' });
            }
        }
    };

    const reply1 = await responsesModel.sendVisionRequest(
        [{ role: 'user', content: 'Steve: check the horizon' }],
        'Describe the view.',
        buf
    );
    assert.equal(reply1, 'A village.');
    assert.equal(responsesPack.input.length, 1);
    assert.ok(Array.isArray(responsesPack.input[0].content));
    assert.deepEqual(responsesPack.input[0].content, [
        { type: 'input_text', text: 'Steve: check the horizon' },
        { type: 'input_text', text: 'Describe the view.***' },
        { type: 'input_image', image_url: expectedUrl },
    ]);

    const compatModel = new GPT('gpt-4o', 'http://127.0.0.1:1/v1');
    let compatPack = null;
    compatModel.openai = {
        chat: {
            completions: {
                create: (pack) => {
                    compatPack = structuredClone(pack);
                    return Promise.resolve({
                        choices: [{ finish_reason: 'stop', message: { content: 'A river.' } }]
                    });
                }
            }
        }
    };

    const reply2 = await compatModel.sendVisionRequest([], 'Describe the view.', buf);
    assert.equal(reply2, 'A river.');
    assert.equal(compatPack.messages.length, 1);
    assert.ok(Array.isArray(compatPack.messages[0].content));
    assert.deepEqual(compatPack.messages[0].content, [
        { type: 'text', text: 'SYSTEM: Describe the view.' },
        { type: 'text', text: 'Describe the view.' },
        { type: 'image_url', image_url: { url: expectedUrl } },
    ]);
});
