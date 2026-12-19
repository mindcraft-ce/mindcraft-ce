// A vision request hands its prompt to the model once, as the system prompt: sendRequest adds it there, so the
// turn with the image carries only the image.
import test from 'node:test';
import assert from 'node:assert/strict';

for (const name of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'XAI_API_KEY', 'MERCURY_API_KEY',
    'CEREBRAS_API_KEY', 'MISTRAL_API_KEY'])
    process.env[name] ??= 'test-key-not-used';

const PROMPT = 'Describe what you see in this picture of the Minecraft world.';
const IMAGE = Buffer.from('jpeg-bytes');

const count = (text, part) => text.split(part).length - 1;

// Providers whose sendVisionRequest builds the turns and passes them on to sendRequest (or, for Claude Code, to
// its shared request path).
const delegating = [
    ['Claude', '../src/models/claude.js', 'Claude', [], 'sendRequest'],
    ['GPT (Responses API)', '../src/models/gpt.js', 'GPT', [], 'sendRequest'],
    ['GPT (custom URL)', '../src/models/gpt.js', 'GPT', ['gpt-4o', 'http://127.0.0.1:1/v1'], 'sendRequest'],
    ['Claude Code', '../src/models/claude_code.js', 'ClaudeCode', [], '_respond'],
    ['OpenRouter', '../src/models/openrouter.js', 'OpenRouter', [], 'sendRequest'],
    ['Grok', '../src/models/grok.js', 'Grok', [], 'sendRequest'],
    ['Mercury', '../src/models/mercury.js', 'Mercury', [], 'sendRequest'],
    ['Cerebras', '../src/models/cerebras.js', 'Cerebras', [], 'sendRequest'],
    ['LM Studio', '../src/models/lmstudio.js', 'LMStudio', [], 'sendRequest'],
    ['Mistral', '../src/models/mistral.js', 'Mistral', [], 'sendRequest'],
];

for (const [label, file, exported, args, method] of delegating) {
    test(`${label} sends the vision prompt once, as the system prompt`, async t => {
        const Provider = (await import(file))[exported];
        const model = new Provider(...args);
        let sent = null;
        t.mock.method(model, method, (turns, system) => { sent = { turns, system }; return Promise.resolve('A tree.'); });
        assert.equal(await model.sendVisionRequest([{ role: 'user', content: 'Steve: look ahead' }], PROMPT, IMAGE), 'A tree.');
        assert.equal(sent.system, PROMPT);
        assert.equal(count(JSON.stringify(sent.turns), PROMPT), 0, 'the prompt is not repeated in the turns');
        const last = sent.turns.at(-1);
        assert.equal(last.role, 'user');
        assert.ok(JSON.stringify(last).includes(IMAGE.toString('base64')), 'the last turn carries the image');
    });
}

test('Andy sends the vision prompt once, as the system prompt', async t => {
    const { Andy } = await import('../src/models/andy.js');
    const model = new Andy('auto');
    let body = null;
    t.mock.method(model, 'send', (_endpoint, sent) => {
        body = sent;
        return Promise.resolve({ choices: [{ finish_reason: 'stop', message: { content: 'A tree.' } }] });
    });
    t.mock.method(console, 'log', () => {});
    await model.sendVisionRequest([{ role: 'user', content: 'Steve: look ahead' }], PROMPT, IMAGE);
    assert.equal(count(JSON.stringify(body.messages), PROMPT), 1);
    assert.equal(body.messages[0].role, 'system');
    assert.equal(body.messages[0].content, PROMPT);
});

test('Ollama sends the vision prompt once, as the system prompt', async t => {
    const { Ollama } = await import('../src/models/ollama.js');
    const model = new Ollama('test-model', 'http://127.0.0.1:1');
    let body = null;
    t.mock.method(model, 'send', (_endpoint, sent) => {
        body = sent;
        return Promise.resolve({ message: { content: 'A tree.' } });
    });
    t.mock.method(console, 'log', () => {});
    await model.sendVisionRequest([{ role: 'user', content: 'Steve: look ahead' }], PROMPT, IMAGE);
    assert.equal(count(JSON.stringify(body.messages), PROMPT), 1);
    assert.equal(body.messages[0].role, 'system');
    assert.equal(body.messages[0].content, PROMPT);
    const last = body.messages.at(-1);
    assert.equal(last.role, 'user');
    assert.deepEqual(last.images, [IMAGE.toString('base64')], 'the last turn carries the image');
});
