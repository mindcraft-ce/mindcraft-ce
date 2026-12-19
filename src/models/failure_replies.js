// What a provider answers in place of a reply when its request fails. A player sees it in chat as the bot's
// answer, which is what it is for. Code that keeps an answer, such as a memory summary, asks isFailureReply
// first and treats the request as failed.

export const BRAIN_DISCONNECTED = 'My brain disconnected, try again.';
export const THOUGHT_TOO_HARD = 'I thought too hard, sorry, try again.';
export const VISION_UNSUPPORTED = 'Vision is only supported by certain models.';
export const UNEXPECTED_ERROR = 'An unexpected error occurred, please try again.';
export const NO_CLAUDE_RESPONSE = 'No response from Claude.';
export const NO_RESPONSE_DATA = 'No response data.';
export const NO_OPENROUTER_RESPONSE = 'No response received.';

const FAILURE_REPLIES = new Set([BRAIN_DISCONNECTED, THOUGHT_TOO_HARD, VISION_UNSUPPORTED, UNEXPECTED_ERROR,
    NO_CLAUDE_RESPONSE, NO_RESPONSE_DATA, NO_OPENROUTER_RESPONSE]);

/** Whether a provider's answer is one of its failure replies rather than a reply from the model. */
export function isFailureReply(answer) {
    return typeof answer === 'string' && FAILURE_REPLIES.has(answer.trim());
}
