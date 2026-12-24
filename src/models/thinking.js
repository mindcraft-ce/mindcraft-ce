// What a model thinks before it answers can come inside its reply, between <think> and </think>. The answer is
// what is left without it: thinking can name commands the model weighed and turned down, so none of it may be
// read as one.
//
// A provider hands on the reply as the model wrote it, and the prompter takes the thinking out of every reply.
// Only a provider that asks again when the thinking never ended looks for it itself (thinkingUnfinished).

const OPEN = '<think>', CLOSE = '</think>';

// The reply without its finished thinking. Some chat templates open the block themselves, in the prompt, so a
// closing tag alone ends thinking that began with the reply.
function withoutFinished(reply) {
    const rest = reply.replace(/<think>[\s\S]*?<\/think>/gi, '');
    const close = rest.toLowerCase().lastIndexOf(CLOSE);
    return close === -1 ? rest : rest.slice(close + CLOSE.length);
}

/**
 * Whether a reply ends in the middle of the model's thinking, as one cut off at the output limit can.
 * @param {string} reply
 */
export function thinkingUnfinished(reply) {
    return withoutFinished(reply).toLowerCase().includes(OPEN);
}

/**
 * A reply without the model's thinking: the answer, which is empty when the model only thought. A reply with
 * no thinking in it, or that is no text, comes back as it is.
 * @template T
 * @param {T} reply
 * @returns {T}
 */
export function withoutThinking(reply) {
    if (typeof reply !== 'string' || !/<\/?think>/i.test(reply)) return reply;
    const rest = withoutFinished(reply);
    const open = rest.toLowerCase().indexOf(OPEN);
    return (open === -1 ? rest : rest.slice(0, open)).trim();
}
