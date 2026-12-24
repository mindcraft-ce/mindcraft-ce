// DeepSeek's own API, with tools in the request and thinking on (its default): every assistant turn sent back
// must carry the thinking it came with, as `reasoning_content`, a turn that called no tool too. The API here is a
// stand-in that refuses what the documented one refuses (https://api-docs.deepseek.com/guides/thinking_mode).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BrainAgent } from '../src/agent/agents/brain.js';
import { sendToolRequest, toolCallMessage } from '../src/models/_tool_request.js';
import { DeepSeek } from '../src/models/deepseek.js';
import { Prompter } from '../src/models/prompter.js';
import { setSettings } from '../src/agent/settings.js';

const TOOLS = [{ type: 'function', function: { name: 'stats', description: '', parameters: { type: 'object', properties: {} } } }];
const MODELS = ['deepseek-flash', 'deepseek-v4-pro'];

function deepseek(t, replies, params) {
    const had = process.env.DEEPSEEK_API_KEY;
    process.env.DEEPSEEK_API_KEY = 'test';
    t.after(() => { if (had === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = had; });
    for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {});
    const model = new DeepSeek(undefined, undefined, params);
    const packs = [];
    model.openai = { chat: { completions: { create: async pack => {
        packs.push(structuredClone(pack));
        if (!MODELS.includes(pack.model)) throw Object.assign(new Error(`400 Model Not Exist: ${pack.model}`), { status: 400 });
        const thinks = pack.thinking?.type !== 'disabled';
        if (thinks && pack.tools && pack.messages.some(turn => turn.role === 'assistant' && typeof turn.reasoning_content !== 'string'))
            throw Object.assign(new Error('400 The `reasoning_content` in the thinking mode must be passed back to the API.'), { status: 400 });
        const { thought, ...message } = replies[Math.min(packs.length, replies.length) - 1];
        return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '', ...message, ...(thinks ? { reasoning_content: thought ?? '' } : {}) } }] };
    } } } };
    return { model, packs };
}

const callStats = id => [{ id, type: 'function', function: { name: 'stats', arguments: '{}' } }];
const thoughts = pack => pack.messages.filter(turn => turn.role === 'assistant').map(turn => turn.reasoning_content);

test('what the model thought goes back with each of its turns, one that called no tool too', async t => {
    const { model, packs } = deepseek(t, [{ thought: 'look first', tool_calls: callStats('a') }, { thought: 'all is well', content: 'I am fine.' }, { thought: 'bye', content: 'Bye.' }]);
    const history = [{ role: 'user', content: 'How are you?' }];
    history.push(toolCallMessage(...await sendToolRequest(model, history, 'System.', TOOLS)));
    history.push({ role: 'tool', name: 'stats', tool_call_id: 'a', content: 'Health: 20' });
    history.push(toolCallMessage(...await sendToolRequest(model, history, 'System.', TOOLS)));
    history.push({ role: 'user', content: 'Good.' });
    const [text] = await sendToolRequest(model, history, 'System.', TOOLS);
    assert.equal(text, 'Bye.');
    assert.deepEqual(packs.map(thoughts), [[], ['look first'], ['look first', 'all is well']]);
});

test('a turn kept without its thinking, as the bot\'s history keeps them, is sent with none', async t => {
    const { model, packs } = deepseek(t, [{ content: 'Hello again.' }]);
    const history = [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello.' }, { role: 'user', content: 'Hi again' }];
    assert.equal((await sendToolRequest(model, history, 'System.', TOOLS))[0], 'Hello again.');
    assert.deepEqual(thoughts(packs[0]), ['']);
    assert.equal(history[1].reasoning_content, undefined, 'the history itself is left as it is');
});

test('with thinking turned off nothing is sent back', async t => {
    const { model, packs } = deepseek(t, [{ content: 'Hello again.' }], { thinking: { type: 'disabled' } });
    const history = [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello.' }, { role: 'user', content: 'Hi again' }];
    assert.equal((await sendToolRequest(model, history, 'System.', TOOLS))[0], 'Hello again.');
    assert.deepEqual(thoughts(packs[0]), [undefined]);
});

test('the Brain keeps the thinking of its turns for its next request', async t => {
    t.after(() => setSettings({}));
    setSettings({ base_profile: 'assistant', num_examples: 0, blocked_actions: [] });
    const { model, packs } = deepseek(t, [{ thought: 'just greet', content: '{"route":"rp","reply":"Hello."}' }, { thought: 'again', content: '{"route":"rp","reply":"Hello again."}' }]);
    const agent = { name: 'TestBot', bot: null, blocked_actions: [], history: { memory: '', getHistory: () => [] } };
    const prompter = agent.prompter = new Prompter(agent, { name: 'TestBot', model: 'ollama/test', cooldown: 0 });
    prompter.replaceStrings = async part => part;
    prompter.brain_model = model;
    const brain = new BrainAgent(agent, null);
    await brain.processRequest('Player', 'hi');
    await brain.processRequest('Player', 'hi again');
    assert.deepEqual(thoughts(packs[1]), ['just greet']);
});

test('without a model named, DeepSeek is asked for one it serves', async t => {
    const { model, packs } = deepseek(t, [{ content: 'Hello.' }]);
    assert.equal(await model.sendRequest([{ role: 'user', content: 'Hi' }], 'System.'), 'Hello.');
    await sendToolRequest(model, [{ role: 'user', content: 'Hi' }], 'System.', TOOLS);
    assert.deepEqual(packs.map(pack => pack.model), ['deepseek-flash', 'deepseek-flash']);
    assert.ok(MODELS.includes(JSON.parse(readFileSync(new URL('../profiles/deepseek.json', import.meta.url), 'utf8')).model));
});
