// A model's thinking, when it comes inside the reply, is taken out of every reply in one place, the prompter
// (src/models/thinking.js). The providers hand on what the model wrote.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Prompter } from '../src/models/prompter.js';
import { thinkingUnfinished, withoutThinking } from '../src/models/thinking.js';
import { setSettings } from '../src/agent/settings.js';
import { GroqCloudAPI } from '../src/models/groq.js';
import { HuggingFace } from '../src/models/huggingface.js';
import { Hyperbolic } from '../src/models/hyperbolic.js';
import { LMStudio } from '../src/models/lmstudio.js';
import { Novita } from '../src/models/novita.js';

const TOO_HARD = 'I thought too hard, sorry, try again.';

test('the answer is what is left without the thinking', () => {
    const answers = {
        'Hello there. ': 'Hello there. ',
        '': '',
        '<think>!stop?</think>\nHello': 'Hello',
        '<THINK>!stop?</Think>Hello': 'Hello',
        'I considered !stop.</think>Hello': 'Hello',
        'plan</think>Hi! <think>ok</think>': 'Hi!',
        '<think>a<think>b</think>c</think>Hello': 'Hello',
        'One <think>a</think>two': 'One two',
        '<think>I considered !stop': '',
        '<think>first</think><think>!stop': '',
        'Hello <think>a <think>!stop': 'Hello',
        '<think>only this</think>': '',
    };
    for (const [reply, answer] of Object.entries(answers)) assert.equal(withoutThinking(reply), answer, reply);
    for (const nothing of [null, undefined]) assert.equal(withoutThinking(nothing), nothing);
});

test('thinking is unfinished when the last block never closes', () => {
    for (const reply of ['<think>hm', 'plan</think>Hi! <think>hm', '<think>a</think><Think>b'])
        assert.equal(thinkingUnfinished(reply), true, reply);
    for (const reply of ['Hi', 'plan</think>Hi', '<think>a</think>Hi', '<think>only this</think>'])
        assert.equal(thinkingUnfinished(reply), false, reply);
});

function prompterAnswering(t, reply) {
    t.after(() => setSettings({}));
    setSettings({ base_profile: 'assistant', num_examples: 0, blocked_actions: [] });
    for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {});
    const agent = { name: 'TestBot', bot: null, blocked_actions: [],
        history: { memory: '', getHistory: () => [], turns: [] } };
    const prompter = agent.prompter = new Prompter(agent, { name: 'TestBot', model: 'ollama/test', cooldown: 0 });
    prompter.replaceStrings = async part => part;
    let asked = 0;
    const answer = async () => { asked++; return reply; };
    const model = { constructor: { prefix: 'scripted' }, model_name: 'scripted', sendRequest: answer, sendVisionRequest: answer,
        sendToolRequest: async () => [await answer(), []] };
    prompter.chat_model = prompter.code_model = prompter.vision_model = model;
    return { prompter, asked: () => asked };
}

const TURNS = [{ role: 'user', content: 'Player: hi' }];
const PATHS = {
    conversation: p => p.promptConvo(TURNS, true),
    coding: p => p.promptCoding(TURNS),
    summary: p => p.promptMemSaving(TURNS),
    picture: p => p.promptVision(TURNS, Buffer.from('jpeg')),
    'picture for a task': p => p.requestVision(TURNS, 'Describe it.', Buffer.from('jpeg')),
    tools: async p => (await p.requestTools(TURNS, 'System.', []))[0],
};

for (const [name, ask] of Object.entries(PATHS)) {
    test(`the thinking is taken out of a reply: ${name}`, async t => {
        for (const reply of ['<think>!stop? no.</think>Hello', '!stop? no.</think>Hello', 'Hello<think>and !stop']) {
            const { prompter } = prompterAnswering(t, reply);
            assert.equal(await ask(prompter), 'Hello', reply);
            t.mock.restoreAll();
        }
    });
}

test('whether to answer another bot is read from the answer, not from the thinking before it', async t => {
    const { prompter } = prompterAnswering(t, '<think>They ask me something, so I should.</think>\nRespond');
    assert.equal(await prompter.promptShouldRespondToBot('hello'), true);
});

test('a reply that only names another bot in its thinking is not asked for again', async t => {
    const { prompter, asked } = prompterAnswering(t, '<think>It is marked (FROM OTHER BOT).</think>Hello');
    assert.equal(await prompter.promptConvo(TURNS), 'Hello');
    assert.equal(asked(), 1);
});

// Each provider, and how a test scripts what its model writes.
const completion = content => ({ choices: [{ finish_reason: 'stop', message: { content } }] });
const openAI = (Provider, client) => t => {
    const provider = Object.create(Provider.prototype);
    Object.assign(provider, { params: {}, model_name: 'test' });
    return { provider, script: reply => { provider[client] = { chat: { completions: { create: async () => completion(reply()) } } }; } };
};
const PROVIDERS = {
    groq: openAI(GroqCloudAPI, 'groq'),
    lmstudio: openAI(LMStudio, 'openai'),
    novita: openAI(Novita, 'openai'),
    hyperbolic: t => ({ provider: Object.assign(Object.create(Hyperbolic.prototype), { modelName: 'test', apiUrl: 'http://127.0.0.1:1' }),
        script: reply => t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => completion(reply()) })) }),
    huggingface: () => {
        const provider = Object.assign(Object.create(HuggingFace.prototype), { params: {}, model_name: 'test' });
        return { provider, script: reply => { provider.huggingface = { async *chatCompletionStream() { yield { choices: [{ delta: { content: reply() } }] }; } }; } };
    },
};

for (const [name, make] of Object.entries(PROVIDERS)) {
    test(`${name} hands on the reply as the model wrote it`, async t => {
        for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {});
        const { provider, script } = make(t);
        for (const reply of ['<think>hm</think>Hello', 'hm</think>Hello', 'Hello']) {
            script(() => reply);
            assert.equal(await provider.sendRequest(TURNS, 'System.'), reply);
        }
    });
}

for (const name of ['hyperbolic', 'huggingface']) {
    test(`${name} asks again while the thinking is unfinished`, async t => {
        for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {});
        const { provider, script } = PROVIDERS[name](t);
        let asked = 0;
        script(() => ++asked === 1 ? '<think>one</think><think>hm' : 'Hello');
        assert.equal(await provider.sendRequest(TURNS, 'System.'), 'Hello');
        assert.equal(asked, 2);
        script(() => '<think>hm');
        assert.equal(await provider.sendRequest(TURNS, 'System.'), TOO_HARD);
    });
}
