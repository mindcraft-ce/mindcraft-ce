// Replies of a model that can't be used: an empty one, one cut off at the output limit, and one whose tool call
// can't be read. Each is an error that carries a line for the model on what was wrong, so that it can be asked again
// (prompter.js, `requestTools`). An answer the provider refused to give, or a request it turned away, is none of these.

// How often in a row a model is asked again before the request fails.
const ASKED_AGAIN = 2;

export class BadReply extends Error {
    /**
     * @param {string} message - what happened, for the log
     * @param {string} correction - what the model is told
     */
    constructor(message, correction) {
        super(message);
        this.name = 'BadReply';
        this.correction = correction;
    }
}

export const emptyReply = () => new BadReply('Provider returned an empty completion',
    'Your last reply was empty. Go on: call a tool, or give your answer in words.');
export const cutOffReply = () => new BadReply('Tool response was truncated; increase the output token limit',
    'Your last reply was cut off at the output limit, so none of it was used. Be brief, and call one tool.');
/** @param {string} what - which call can't be read, and why */
export const unreadableCall = what => new BadReply(`Provider returned a malformed tool call: ${what}`,
    `Your last reply could not be used: ${what}. Send the tool call again, with its arguments as one JSON object.`);

// Some hosts read the model's tool call themselves, and answer one they can't read with an error: Groq by its code,
// Ollama in words.
function readAsBadReply(error) {
    if (error instanceof BadReply) return error;
    const code = error?.error?.error?.code ?? error?.error?.code ?? error?.code;
    return code === 'tool_use_failed' || /error parsing tool call/i.test(error?.message ?? '')
        ? unreadableCall('its tool call was not in the form the host can read') : null;
}

/**
 * Asks a model, and asks again when its reply can't be used, with a turn that says what was wrong. That turn is sent
 * after the conversation, for the one request, and is not kept: what the model wrote is not in the conversation either.
 * @param {(corrections: object[]) => Promise<any>} ask - sends the request, with these turns after the conversation
 * @param {() => boolean} cancelled - whether the asker has given up
 * @returns {Promise<any>} what `ask` answered
 */
export async function askForUsableReply(ask, cancelled) {
    let corrections = [];
    for (let again = 0; ; again++) {
        try {
            return await ask(corrections);
        } catch (error) {
            const bad = readAsBadReply(error);
            if (!bad || again === ASKED_AGAIN || cancelled()) throw error;
            console.warn(`The model's reply could not be used (${error.message}). Asking again, ${again + 1} of ${ASKED_AGAIN}.`);
            corrections = [{ role: 'user', content: `[Reply not used] ${bad.correction}` }];
        }
    }
}
