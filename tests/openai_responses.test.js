// Native tools on OpenAI's own API go through its responses endpoint, where its models reason with tools on, and what a
// model thought before a tool call goes back to it with the tool's result. The API here is a stand-in that refuses what
// OpenAI refuses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sendToolRequest, toolCallMessage } from '../src/models/_tool_request.js';
import { UsageMeter } from '../src/models/usage.js';

for (const key of ['OPENAI_API_KEY', 'AZURE_OPENAI_API_KEY']) process.env[key] ??= 'test-key-not-used';
delete process.env.OPENAI_BASE_URL;
const { GPT } = await import('../src/models/gpt.js');
const { AzureGPT } = await import('../src/models/azure.js');

const TOOLS = [{ type: 'function', function: { name: 'placeHere', description: 'Places a block.', parameters: { type: 'object', properties: { type: { type: 'string' }, note: { type: 'string' } }, required: ['type'] } } }];
const ASKED = [{ role: 'user', content: 'player: place dirt' }];
const THOUGHT = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'sealed' };
const CALL = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'placeHere', arguments: '{"type":"dirt"}', status: 'completed' };
const says = text => ({ type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text }] });
const refuse = message => { throw Object.assign(new Error(`400 ${message}`), { status: 400 }); };

test.beforeEach(t => { t.mock.method(console, 'log', () => {}); });

/** Puts a stand-in for the API behind a model. Its responses endpoint gives these answers in turn. */
function standIn(model, answers = []) {
    const responses = [], chat = [];
    model.openai.responses = { create: async pack => {
        responses.push(structuredClone(pack));
        for (const name of ['reasoning_effort', 'max_tokens', 'max_completion_tokens', 'verbosity']) if (name in pack) refuse(`Unsupported parameter: '${name}'.`);
        const answer = await answers.shift() ?? [says('ok')];
        return Array.isArray(answer) ? { status: 'completed', output: answer, output_text: 'ok', usage: { input_tokens: 100, output_tokens: 7 } } : answer;
    } };
    model.openai.chat = { completions: { create: async pack => {
        chat.push(structuredClone(pack));
        if ('reasoning' in pack) refuse("Unknown parameter: 'reasoning'.");
        if (pack.tools && (pack.reasoning_effort ?? 'none') !== 'none') refuse('Function tools with reasoning_effort are not supported for this model in /v1/chat/completions.');
        return await { choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] };
    } } };
    return { model, responses, chat };
}
const openai = (answers, params, name = 'gpt-5.4') => standIn(new GPT(name, undefined, params), answers);

test('the gpt profile works with native tools', async () => {
    const { model: name, params } = JSON.parse(readFileSync(new URL('../profiles/gpt.json', import.meta.url), 'utf8')).model;
    const { model, responses } = openai([[THOUGHT, CALL]], params, name);
    const [text, calls] = await sendToolRequest(model, ASKED, 'You are a bot.', TOOLS);
    assert.deepEqual([text, calls.length, calls[0].id, calls[0].name, calls[0].arguments], ['', 1, 'call_1', 'placeHere', { type: 'dirt' }]);
    assert.deepEqual(responses, [{
        store: false, include: ['reasoning.encrypted_content'], model: 'gpt-5.4', instructions: 'You are a bot.', input: ASKED,
        reasoning: { effort: 'low' }, tools: [{ type: 'function', ...TOOLS[0].function, strict: false }],
    }]);
});

test('how much to reason can be written either way, for text and for tools', async () => {
    for (const params of [{ reasoning_effort: 'low' }, { reasoning: { effort: 'low' } }, { reasoning_effort: 'high', reasoning: { effort: 'low' } }]) {
        const { model, responses } = openai([], params), before = structuredClone(params);
        assert.equal(await model.sendRequest(ASKED, 'system'), 'ok');
        assert.equal((await sendToolRequest(model, ASKED, 'system', TOOLS))[0], 'ok');
        assert.deepEqual(responses.map(pack => pack.reasoning), [{ effort: 'low' }, { effort: 'low' }]);
        assert.deepEqual(model.params, before);
    }
});

test('a reply\'s length and an answer in a set form are asked for by the endpoint\'s own names', async () => {
    const schema = { type: 'object', properties: { yes: { type: 'boolean' } } };
    const { model, responses } = openai([[says('{"yes":true}')]], { max_tokens: 900, verbosity: 'low' });
    await sendToolRequest(model, ASKED, 'system', [], { type: 'json_schema', json_schema: { name: 'answer', schema } });
    assert.equal(responses[0].max_output_tokens, 900);
    assert.deepEqual(responses[0].text, { verbosity: 'low', format: { type: 'json_schema', name: 'answer', schema, strict: false } });
    assert.equal('tools' in responses[0], false);
});

test('without tools the model\'s thoughts are not asked for, which one that does not reason would refuse', async () => {
    const { model, responses } = openai([], undefined, 'gpt-4o-mini');
    await sendToolRequest(model, ASKED, 'system');
    assert.equal('include' in responses[0], false);
    assert.equal(responses[0].store, false);
});

test('a reply that can\'t be used can be asked for again, and a lone tab in conversation is silence', async () => {
    const cut = { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [says('I w')] };
    await assert.rejects(sendToolRequest(openai([cut]).model, ASKED, 'system', TOOLS), { name: 'BadReply' });
    assert.deepEqual(await sendToolRequest(openai([[says('\t')]]).model, ASKED, 'system', TOOLS, null, { role: 'conversation' }), ['', []]);
});

test('what the model thought before a call goes back with the result', async () => {
    const { model, responses } = openai([[THOUGHT, says('Here.'), CALL], [says('Placed.')]]);
    const [text, calls] = await sendToolRequest(model, ASKED, 'system', TOOLS);
    const turns = [...ASKED, toolCallMessage(text, calls), { role: 'tool', tool_call_id: 'call_1', name: 'placeHere', content: 'Placed dirt.' }];
    assert.deepEqual(await sendToolRequest(model, turns, 'system', TOOLS), ['Placed.', []]);
    assert.deepEqual(responses[1].input, [...ASKED, THOUGHT, says('Here.'), CALL, { type: 'function_call_output', call_id: 'call_1', output: 'Placed dirt.' }]);
});

test('a turn without the model\'s own items goes back as its text and calls', async () => {
    const { encrypted_content: _, ...bare } = THOUGHT;
    const { model, responses } = openai([[bare, says('Here.'), CALL], [says('Placed.')]]);
    const [text, calls] = await sendToolRequest(model, ASKED, 'system', TOOLS);
    await sendToolRequest(model, [...ASKED, toolCallMessage(text, calls), { role: 'system', content: 'It is night.' }], 'system', TOOLS);
    assert.deepEqual(responses[1].input, [...ASKED, { role: 'assistant', content: 'Here.' },
        { type: 'function_call', call_id: 'call_1', name: 'placeHere', arguments: '{"type":"dirt"}' }, { role: 'system', content: 'It is night.' }]);
});

test('a url of one\'s own and Azure keep chat completions, with the params as they are', async t => {
    const elsewhere = [new GPT('gpt-5.4', 'http://127.0.0.1:1/v1', { temperature: 0.5 }),
        new AzureGPT('gpt-5.4', 'https://test.openai.azure.com', { apiVersion: '2025-01-01', temperature: 0.5 })];
    process.env.OPENAI_BASE_URL = 'http://127.0.0.1:1/v1';
    t.after(() => { delete process.env.OPENAI_BASE_URL; });
    elsewhere.push(new GPT('gpt-5.4', undefined, { temperature: 0.5 }));
    for (const made of elsewhere) {
        const { model, chat, responses } = standIn(made);
        assert.equal((await sendToolRequest(model, ASKED, 'system', TOOLS))[0], 'ok');
        assert.deepEqual([chat.length, responses.length, chat[0].temperature], [1, 0, 0.5]);
    }
});

test('an answer that can\'t be used says why', async () => {
    for (const [answer, why] of [
        [{ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [says('I w')] }, /truncated/],
        [{ status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [] }, /blocked completion: content_filter/],
        [[{ type: 'message', content: [{ type: 'refusal', refusal: 'No.' }] }], /declined completion: No\./],
        [{ status: 'failed', error: { message: 'The server had an error' }, output: [] }, /The server had an error/],
        [{}, /no completion/], [[THOUGHT], /empty completion/],
    ]) await assert.rejects(sendToolRequest(openai([answer]).model, ASKED, 'system', TOOLS), why, JSON.stringify(answer));
});

test('a usage budget counts these requests, once each', async () => {
    const meter = new UsageMeter({ tokens_per_hour: 200 }), { model } = openai();
    meter.instrument(model);
    await sendToolRequest(model, ASKED, 'system', TOOLS);
    assert.deepEqual([meter.snapshot().calls, meter.snapshot().tokens_last_hour], [1, 107]);
    await model.sendRequest(ASKED, 'system');
    assert.deepEqual([meter.snapshot().calls, meter.snapshot().tokens_last_hour], [2, 214]);
    await assert.rejects(sendToolRequest(model, ASKED, 'system', TOOLS), /budget reached/);
});
