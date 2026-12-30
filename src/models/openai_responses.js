// Native tools on OpenAI's own API. They go through its responses endpoint, where every model takes tools and reasons
// too: from GPT-5.4 on, chat completions takes tools only from a model that doesn't reason.

import { cutOffReply } from './bad_reply.js';

const OPENAI = /^https:\/\/(?:[a-z]+\.)?api\.openai\.com\//;

/**
 * Whether a provider's tool requests go to the responses endpoint. A profile's own `url`, Azure, or another address the
 * OpenAI library was given gets chat completions: servers that speak OpenAI's API seldom have more.
 */
export function usesResponses(provider) {
    return provider.constructor.prefix === 'openai' && !provider.url && OPENAI.test(provider.openai?.baseURL ?? '');
}

/**
 * A profile's params as the responses endpoint takes them. How much to reason, how long a reply may be and how much is
 * said in it have other names on chat completions, and a profile may use either's.
 */
export function responsesParams(params) {
    const { reasoning_effort: effort, max_tokens: length, max_completion_tokens: limit = length, verbosity, ...rest } = params ?? {};
    return {
        ...(limit === undefined ? {} : { max_output_tokens: limit }), ...rest,
        ...(effort === undefined ? {} : { reasoning: { effort, ...rest.reasoning } }),
        ...(verbosity === undefined ? {} : { text: { verbosity, ...rest.text } }),
    };
}

// A turn of the conversation, as items of a request's input.
function itemsOf(turn) {
    if (turn.role === 'tool') return [{ type: 'function_call_output', call_id: turn.tool_call_id, output: turn.content }];
    // The model's own items, what it thought among them, let it go on from there after a tool's result.
    if (turn.provider_content) return turn.provider_content;
    return [
        ...(turn.content || !turn.tool_calls ? [{ role: turn.role, content: turn.content }] : []),
        ...(turn.tool_calls ?? []).map(call => ({ type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments })),
    ];
}

export function responsesRequest(model, params, history, systemMessage, tools = [], responseFormat = null) {
    const { text, ...rest } = responsesParams(params);
    const format = responseFormat && { type: 'json_schema', name: responseFormat.json_schema.name, schema: responseFormat.json_schema.schema, strict: false };
    return {
        // Nothing is kept there from one request to the next, so what the model thought comes along, encrypted. Only tool
        // calls send it back, and without tools a model that doesn't reason (gpt-4o-mini) refuses to be asked for it.
        store: false, ...(tools.length ? { include: ['reasoning.encrypted_content'] } : {}),
        ...rest, model, ...(systemMessage ? { instructions: systemMessage } : {}), input: history.flatMap(itemsOf),
        ...(text || format ? { text: { ...text, ...(format ? { format } : {}) } } : {}),
        // Left out, `strict` would be true, and every tool's optional arguments required.
        ...(tools.length ? { tools: tools.map(({ function: { name, description, parameters } }) => ({ type: 'function', name, description, parameters, strict: false })) } : {}),
    };
}

/** A response as its text, its tool calls, and its items when they can be sent back. One that can't be used throws. */
export function readResponse(response) {
    const { output, status, incomplete_details: incomplete, error } = response ?? {};
    if (error || status === 'failed') throw new Error(`Provider returned no completion: ${error?.message ?? status}`);
    if (!Array.isArray(output)) throw new Error('Provider returned no completion');
    if (incomplete?.reason === 'max_output_tokens') throw cutOffReply();
    if (incomplete) throw new Error(`Provider blocked completion: ${incomplete.reason}`);
    const parts = output.filter(item => item.type === 'message').flatMap(item => item.content);
    const declined = parts.find(part => part.type === 'refusal');
    if (declined) throw new Error(`Provider declined completion: ${declined.refusal}`);
    // A thought that came without its content can't be sent back, and then the turn goes back as plain text and calls.
    const whole = output.every(item => item.type !== 'reasoning' || item.encrypted_content);
    return [parts.filter(part => part.type === 'output_text').map(part => part.text).join('\n'),
        output.filter(item => item.type === 'function_call').map(call => ({ id: call.call_id, name: call.name, arguments: call.arguments })), whole ? output : null];
}
