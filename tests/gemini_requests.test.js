import test from 'node:test';
import assert from 'node:assert/strict';
import { sendToolRequest } from '../src/models/_tool_request.js';

process.env.GEMINI_API_KEY ??= 'test-key-not-used';
const { Gemini } = await import('../src/models/gemini.js');

const VALID_GEMINI_HARM_CATEGORIES = new Set([
    'HARM_CATEGORY_HARASSMENT',
    'HARM_CATEGORY_HATE_SPEECH',
    'HARM_CATEGORY_SEXUALLY_EXPLICIT',
    'HARM_CATEGORY_DANGEROUS_CONTENT',
    'HARM_CATEGORY_CIVIC_INTEGRITY',
]);

function captureSerializedRequests(model) {
    const requests = [];
    model.genAI.models.apiClient.request = (req) => {
        requests.push({
            path: req.path,
            httpMethod: req.httpMethod,
            body: JSON.parse(req.body),
        });
        const payload = {
            candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
        };
        return Promise.resolve({
            text: JSON.stringify(payload),
            json: () => Promise.resolve(payload),
        });
    };
    return requests;
}

test('Gemini text and vision requests serialize systemInstruction, params, and valid safetySettings under @google/genai config', async (t) => {
    t.mock.method(console, 'log', () => {});
    const model = new Gemini(undefined, null, { temperature: 0.25, maxOutputTokens: 512 });
    for (const setting of model.safetySettings) {
        assert.ok(
            VALID_GEMINI_HARM_CATEGORIES.has(setting.category),
            `unexpected non-Gemini HarmCategory ${setting.category}`,
        );
    }

    const requests = captureSerializedRequests(model);

    const textReply = await model.sendRequest([{ role: 'user', content: 'hello' }], 'TEXT_SYS');
    assert.equal(textReply, 'ok');
    assert.equal(requests.length, 1);
    assert.match(requests[0].path, /gemini-2\.5-flash:generateContent$/);
    assert.equal(requests[0].body.systemInstruction?.parts?.[0]?.text, 'TEXT_SYS');
    assert.equal(requests[0].body.generationConfig?.temperature, 0.25);
    assert.equal(requests[0].body.generationConfig?.maxOutputTokens, 512);
    assert.equal(requests[0].body.safetySettings?.length, 4);

    const visionReply = await model.sendVisionRequest(
        [{ role: 'user', content: 'what is ahead?' }],
        'VISION_SYS',
        Buffer.from('fake-jpeg-bytes'),
    );
    assert.equal(visionReply, 'ok');
    assert.equal(requests.length, 2);
    assert.match(requests[1].path, /gemini-2\.5-flash:generateContent$/);
    assert.equal(requests[1].body.systemInstruction?.parts?.[0]?.text, 'VISION_SYS');
    assert.equal(requests[1].body.generationConfig?.temperature, 0.25);
    assert.equal(requests[1].body.generationConfig?.maxOutputTokens, 512);
    assert.equal(requests[1].body.safetySettings?.length, 4);
});

test('Gemini native tool requests forward configured safetySettings and custom baseUrl into @google/genai', async () => {
    const model = new Gemini('gemini-2.5-flash', 'https://custom-gemini.example/v1beta', { temperature: 0.1 });
    assert.equal(model.genAI.models.apiClient.getBaseUrl(), 'https://custom-gemini.example/v1beta');
    const requests = captureSerializedRequests(model);
    const tools = [
        {
            type: 'function',
            function: {
                name: 'stats',
                description: 'Read stats',
                parameters: { type: 'object', properties: {} },
            },
        },
    ];
    const [text, calls] = await sendToolRequest(
        model,
        [{ role: 'user', content: 'check stats' }],
        'TOOL_SYS',
        tools,
    );
    assert.equal(text, 'ok');
    assert.deepEqual(calls, []);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.safetySettings?.length, 4);
    assert.equal(requests[0].body.generationConfig?.temperature, 0.1);
    assert.equal(requests[0].body.systemInstruction?.parts?.[0]?.text, 'TOOL_SYS');
});
