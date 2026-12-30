// A bot's model can be changed while it plays, to one of another provider. The conversation goes on, with turns in it
// that the other provider's model wrote and signed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sendToolRequest, toolCallMessage } from '../src/models/_tool_request.js';
import { NAMES, SIGNED, strictProvider } from './helpers/strict_providers.js';

const TOOLS = [{ type: 'function', function: { name: 'stats', description: 'Tells how the bot is.', parameters: { type: 'object', properties: {} } } }];

/** Has a model answer the conversation, and puts its turn and the results of its calls there. */
async function answer({ model }, history) {
    const [text, calls, reasoning] = await sendToolRequest(model, history, 'System.', TOOLS);
    history.push(toolCallMessage(text, calls, reasoning), ...calls.map(call => ({ role: 'tool', name: call.name, tool_call_id: call.id, content: 'Health: 20' })));
}

for (const before of NAMES) for (const after of NAMES.filter(name => name !== before)) {
    test(`${after} goes on with a conversation that ${before} began, and ${before} takes it up again`, async () => {
        const first = strictProvider(before, [['stats'], ['stats']]), second = strictProvider(after, [['stats'], ['stats']]);
        const history = [{ role: 'user', content: 'Steve: how are you?' }];
        await answer(first, history);
        await answer(second, history); // in the middle of a turn: the results of the other's calls are the last thing said
        history.push({ role: 'user', content: 'Steve: and now?' });
        await answer(second, history);
        await answer(first, history);
        const signature = name => JSON.stringify(SIGNED[name] ?? 'nothing signed');
        assert.ok(!JSON.stringify(second.sent).includes(signature(before)), 'what one thought is not sent to the other');
        assert.ok(!JSON.stringify(first.sent).includes(signature(after)));
        for (const [name, { sent }] of [[before, first], [after, second]])
            if (SIGNED[name]) assert.ok(JSON.stringify(sent.at(-1)).includes(signature(name)), 'and its own comes back to it as it was');
    });
}

test('the calls another provider\'s model made, and what came of them, are all there', async () => {
    const history = [{ role: 'user', content: 'Steve: how are you?' }];
    await answer(strictProvider('claude', [['stats'], ['stats']]), history);
    const { model, sent } = strictProvider('gemini');
    await sendToolRequest(model, history, 'System.', TOOLS);
    const call = { functionCall: { name: 'stats', args: {} } }, result = { role: 'user', parts: [{ functionResponse: { name: 'stats', response: { result: 'Health: 20' } } }] };
    assert.deepEqual(sent[0].slice(1), [{ role: 'model', parts: [{ ...call, thoughtSignature: 'skip_thought_signature_validator' }, call] }, result, result]);
});

test('another model of the same provider is sent the turn as it was', async () => {
    const history = [{ role: 'user', content: 'Steve: how are you?' }];
    await answer(strictProvider('claude'), history);
    const { model, sent } = strictProvider('claude');
    await sendToolRequest({ ...model, model_name: 'claude-other' }, history, 'System.', TOOLS);
    assert.deepEqual(sent[0][1].content[0], SIGNED.claude);
});
