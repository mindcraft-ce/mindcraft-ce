// Stand-ins for the APIs of the providers that send their own form of a turn, and for one that speaks OpenAI's plain
// chat completions. Each refuses what the real one refuses of a conversation, so a turn that another provider's model
// wrote has to reach it in a form it can read.
import assert from 'node:assert/strict';

const refuse = message => { throw Object.assign(new Error(`400 ${message}`), { status: 400 }); };
const onlyKeys = (object, keys, what) => { for (const key of Object.keys(object)) if (!keys.includes(key)) refuse(`${what}.${key}: Extra inputs are not permitted`); };

/** What each model thought and signed, by the name of its provider. It means nothing to another. */
export const SIGNED = {
    claude: { type: 'thinking', thinking: 'hm', signature: 'by-claude' },
    gemini: 'by-gemini',
    openai: { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'by-openai' },
};

function claude(calls, sent) {
    return { anthropic: { messages: { create: async ({ messages }) => {
        sent.push(structuredClone(messages));
        for (const turn of messages) {
            onlyKeys(turn, ['role', 'content'], 'messages');
            for (const block of Array.isArray(turn.content) ? turn.content : [])
                if (!['text', 'tool_use', 'tool_result', 'thinking'].includes(block.type)) refuse(`messages.content.type: ${block.type}`);
        }
        return await { stop_reason: 'tool_use', content: [SIGNED.claude, ...calls().map(({ id, name, args }) => ({ type: 'tool_use', id, name, input: args }))] };
    } } } };
}

function gemini(calls, sent) {
    return { genAI: { models: { generateContent: async ({ contents }) => {
        sent.push(structuredClone(contents));
        const asked = contents.findLastIndex(({ role, parts }) => role === 'user' && !parts.some(part => part.functionResponse));
        for (const [i, { role, parts }] of contents.entries()) {
            for (const part of parts) onlyKeys(part, ['text', 'functionCall', 'functionResponse', 'thoughtSignature'], 'contents.parts');
            const first = parts.find(part => part.functionCall);
            if (i > asked && role === 'model' && first && !first.thoughtSignature) refuse('Function call is missing a thought_signature');
        }
        const parts = calls().map(({ name, args }, i) => ({ functionCall: { name, args }, ...(i ? {} : { thoughtSignature: SIGNED.gemini }) }));
        return await { candidates: [{ finishReason: 'STOP', content: { parts } }], functionCalls: parts.map(part => part.functionCall) };
    } } } };
}

function openai(calls, sent) {
    return Object.assign(new (class { static prefix = 'openai'; })(), { openai: { baseURL: 'https://api.openai.com/v1', responses: { create: async ({ input }) => {
        sent.push(structuredClone(input));
        for (const item of input) {
            if (item.type === undefined) onlyKeys(item, ['role', 'content'], 'input');
            else if (!['message', 'reasoning', 'function_call', 'function_call_output'].includes(item.type)) refuse(`Invalid value: '${item.type}'`);
        }
        return await { status: 'completed', output: [SIGNED.openai, ...calls().map(({ id, name, args }) => ({ type: 'function_call', call_id: id, name, arguments: JSON.stringify(args) }))] };
    } } } });
}

// `prefix`: `deepseek` thinks, and wants what it thought back with every turn of the model's; any other takes no such thing.
const chat = prefix => (calls, sent) => Object.assign(new (class { static prefix = prefix; })(), { openai: { chat: { completions: { create: async ({ messages }) => {
    sent.push(structuredClone(messages));
    const thinks = prefix === 'deepseek';
    for (const turn of messages) {
        onlyKeys(turn, ['role', 'content', 'name', 'tool_calls', 'tool_call_id', ...(thinks ? ['reasoning_content'] : [])], 'messages');
        if (thinks && turn.role === 'assistant' && turn.reasoning_content === undefined) refuse('The reasoning_content in the thinking mode must be passed back to the API.');
    }
    return await { choices: [{ finish_reason: 'tool_calls', message: { content: null, ...(thinks ? { reasoning_content: 'thought' } : {}),
        tool_calls: calls().map(({ id, name, args }) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })) } }] };
} } } } });

const PROVIDERS = { claude, gemini, openai, deepseek: chat('deepseek'), groq: chat('groq') };
export const NAMES = Object.keys(PROVIDERS);

/**
 * @param {string} name - one of NAMES
 * @param {Array<[string, object?]>} [calls] - the tools it calls with every answer, each with its arguments
 * @returns {{model: object, sent: object[]}} the model, and each conversation it was sent, as its API got it
 */
export function strictProvider(name, calls = [['stats']]) {
    assert.ok(PROVIDERS[name], `${name} is one of ${NAMES}`);
    const sent = [];
    let made = 0;
    const model = PROVIDERS[name](() => calls.map(([tool, args = {}]) => ({ id: `${name}_${++made}`, name: tool, args })), sent);
    return { model: Object.assign(model, { model_name: `${name}-test` }), sent };
}
