// A model may write a call's other arguments into the text of one, as tags. They are taken apart where every provider's
// calls are read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sendToolRequest, toolCallMessage } from '../src/models/_tool_request.js';

const text = { type: 'string' };
const TOOLS = [
    { type: 'function', function: { name: 'directTask', description: '', parameters: { type: 'object', required: ['objective'], properties: {
        objective: text, briefing: text, constraints: text, tools: { type: 'array', items: text }, replace: { type: 'boolean' }, steps: { type: 'integer' },
    } } } },
    { type: 'function', function: { name: 'say', description: '', parameters: { type: 'object', required: ['message'], properties: { message: text } } } },
];
/** What becomes of a call with these arguments, from a provider that hands them over parsed. */
async function read(args, name = 'directTask') {
    const model = { constructor: { prefix: 'test' }, model_name: 'test', sendToolRequest: () => Promise.resolve(['', [{ id: 'a', name, arguments: args }]]) };
    const [, [call]] = await sendToolRequest(model, [{ role: 'user', content: 'Go' }], 'Be a bot.', TOOLS);
    return call.arguments;
}

test('arguments written into the text of another become arguments of their own', async () => {
    assert.deepEqual(await read({ objective: 'Get wood.</objective>\n<parameter name="briefing">Two logs are enough.' }),
        { objective: 'Get wood.', briefing: 'Two logs are enough.' });
    assert.deepEqual(await read({ objective: 'Get wood.', briefing: 'Two logs.</briefing>\n<constraints>Stay near.</constraints>\n<parameter name="replace">true' }),
        { objective: 'Get wood.', briefing: 'Two logs.', constraints: 'Stay near.', replace: true });
    // A stray quote, and the closing tag of another argument.
    assert.deepEqual(await read({ objective: 'Get wood.</objective>\n<briefing">Two logs.</objective>\n<parameter name="constraints">Stay near.</parameter>\n<parameter name="replace">false</parameter>\n' }),
        { objective: 'Get wood.', briefing: 'Two logs.', constraints: 'Stay near.', replace: false });
});

test('each is read as what its tool takes there', async () => {
    assert.deepEqual(await read({ objective: 'Dig.', constraints: 'None.</constraints>\n<parameter name="tools">["collectBlocks", "digDown"]</parameter>\n<parameter name="steps">3' }),
        { objective: 'Dig.', constraints: 'None.', tools: ['collectBlocks', 'digDown'], steps: 3 });
    // What can't be read as that stays as it was written, for the tool to say what is wrong with it.
    assert.deepEqual(await read({ objective: 'Dig.</objective>\n<parameter name="replace">perhaps' }), { objective: 'Dig.', replace: 'perhaps' });
});

test('a closing tag left at the end is taken off', async () => {
    assert.deepEqual(await read({ objective: 'Get wood.</objective>\n' }), { objective: 'Get wood.' });
    assert.deepEqual(await read({ message: 'Hello there.</message>' }, 'say'), { message: 'Hello there.' });
});

test('an argument given properly is not replaced by one from a text', async () => {
    assert.deepEqual(await read({ objective: 'Get wood.</objective>\n<parameter name="replace">true', replace: false }), { objective: 'Get wood.', replace: false });
});

test('other text with angle brackets is left alone', async () => {
    for (const objective of ['Build a <b>big</b> house', 'x < 3 and y > 4', 'Say "</objective> is a tag" to Sam', 'Put <briefing> on the sign', 'Write </house>'])
        assert.deepEqual(await read({ objective }), { objective });
    const unknown = { objective: 'Go.</objective>\n<parameter name="briefing">Now.' };
    assert.deepEqual(await read(unknown, 'someOtherTool'), unknown);
});

test('the model is shown its call as it was read, whoever the provider is', async () => {
    const written = { objective: 'Get wood.</objective>\n<parameter name="briefing">Two logs.' }, meant = { objective: 'Get wood.', briefing: 'Two logs.' };
    const thought = { type: 'thinking', thinking: 'Wood first.', signature: 'signed' };
    const claude = { constructor: { prefix: 'anthropic' }, model_name: 'claude-test', params: {}, anthropic: { messages: { create: () => Promise.resolve({
        stop_reason: 'tool_use', content: [thought, { type: 'tool_use', id: 'a', name: 'directTask', input: written }] }) } } };
    const [said, calls] = await sendToolRequest(claude, [{ role: 'user', content: 'Go' }], 'Be a bot.', TOOLS);
    assert.deepEqual(calls[0].arguments, meant);
    // Claude gets its own turn back: what it thought as it was, and the call as it was meant.
    assert.deepEqual(toolCallMessage(said, calls).provider_content, { from: 'claude', content: [thought, { type: 'tool_use', id: 'a', name: 'directTask', input: meant }] });

    const openai = { constructor: { prefix: 'mistral' }, model_name: 'test', params: {}, openai: { chat: { completions: { create: () => Promise.resolve({
        choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'directTask', arguments: JSON.stringify(written) } }] } }] }) } } } };
    const [, [call]] = await sendToolRequest(openai, [{ role: 'user', content: 'Go' }], 'Be a bot.', TOOLS);
    assert.deepEqual(call.arguments, meant);
});
