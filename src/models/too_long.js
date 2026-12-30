// A conversation that is longer than the model takes: it is asked about with its older half left out, as the text
// requests of most providers do a turn at a time. The asker's own copy keeps all of it.

const SAYS_TOO_LONG = /context.?length|context window|prompt is too long|maximum number of tokens|request too large/i;

/** Whether a request was refused because it is too long. One turned away for its rate can speak of tokens too. */
const isTooLong = error => error?.status !== 429 && (error?.code === 'context_length_exceeded' || SAYS_TOO_LONG.test(error?.message ?? ''));

/**
 * The later half of a conversation, or null when nothing in it can start one. It starts at something said to the model
 * or at a turn of the model's own, so that no tool's result is without its call. The model's own turn answers what was
 * said last before it, so that is kept in front.
 */
function laterHalf(messages) {
    const start = messages.findIndex((turn, i) => i >= messages.length / 2 && ['user', 'assistant'].includes(turn.role));
    if (start === -1) return null;
    const later = messages.slice(start), before = messages.slice(0, start);
    if (later[0].role === 'user') return later;
    const asked = before.findLast(turn => turn.role === 'user') ?? before.findLast(turn => turn.role === 'system');
    return asked ? [asked, ...later] : later;
}

/**
 * Asks with a conversation, and with half as much again and again while it is too long.
 * @param {object[]} messages
 * @param {(messages: object[]) => Promise<any>} ask
 */
export async function askShorterWhenTooLong(messages, ask) {
    for (;;) {
        try {
            return await ask(messages);
        } catch (error) {
            const shorter = isTooLong(error) ? laterHalf(messages) : null;
            if (!shorter || shorter.length >= messages.length) throw error;
            console.warn(`The conversation is too long for the model (${messages.length} turns). Asking with ${shorter.length}.`);
            messages = shorter;
        }
    }
}
