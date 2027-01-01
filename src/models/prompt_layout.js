// How a request is laid out from a prompt template, for every model. It goes from what changes least to what
// changes most:
//
//   system prompt (the template without its changing parts)  ->  the conversation so far  ->  the fresh block
//
// so that a provider that reuses the unchanged start of a request (OpenAI, DeepSeek, Gemini and local servers
// do it by themselves) can reuse the system prompt and the whole conversation. The fresh block holds the parts
// of the template that change from turn to turn, filled in for this request alone and sent as its latest
// message, each under the heading of its section. It is never stored in the history.
//
// Marking a request for a cache is the model client's business (prompt_cache.js, for Claude). A client tells
// the fresh block from the conversation by its headings (isFreshTurn).

export const FRESH_HEADING = 'CURRENT STATE (fresh, takes precedence over older observations):';

// The fresh block's sections, in the order it gives them, each under its own heading. Only the live state says
// it takes precedence: the memory summary is older than the conversation before it, and the examples are made
// up. The state comes last, so the block never ends on an example's answer.
const SECTIONS = [
    { name: 'examples', heading: 'EXAMPLES (made up to show how to respond; not part of this conversation):' },
    { name: 'docs', heading: 'CODE DOCS (for this request):' },
    { name: 'memory', heading: 'MEMORY (a summary of older conversation; the conversation above is newer):' },
    { name: 'state', heading: FRESH_HEADING },
];

// What the system prompt says where the changing parts were. Some requests carry none of them (before the bot
// is in the world, with no memory yet), so it doesn't promise they are there.
const NOTE = '(What changes from turn to turn, when there is any, is given in a message after the conversation.)';

// The parts of a template that change from turn to turn, and the section each goes in. `world`: read from the
// world round the bot, so there is nothing to give before the bot is in it.
const CHANGING = [
    // Picked for each message.
    { placeholder: '$EXAMPLES', section: 'examples' },
    // Picked for each coding request.
    { placeholder: '$CODE_DOCS', section: 'docs' },
    // Rewritten whenever the stored history passes max_messages: during a task, every two or three steps. A task
    // keeps every turn the new summary covers in its own history, so nothing is lost by reading it at the end.
    { placeholder: '$MEMORY', section: 'memory' },
    { placeholder: '$STATS', section: 'state', world: true },
    // The map round the bot, with Cartography on.
    { placeholder: '$TOPOGRAPHY', section: 'state', world: true },
    { placeholder: '$INVENTORY', section: 'state', world: true },
    { placeholder: '$ACTION', section: 'state' },
    // What the agent's modules say of how things stand (SITUATION, points.js).
    { placeholder: '$SITUATION', section: 'state', world: true },
];
const PARTS = CHANGING.map(part => part.placeholder);

const PLACEHOLDER = /\$[A-Z_]+/g;
// An element with nothing in it, such as <stats></stats>.
const EMPTY_ELEMENT = /<([\w-]+)[^>]*>\s*<\/\1>/g;

/**
 * Splits a template into the system prompt and the parts it sends in the fresh block. A line that held only
 * changing parts goes; the note takes the first one's place. A changing part among other text on a line is
 * taken out of it. The goal ($SELF_PROMPT) changes only when one is set or dropped, and stays.
 * @param {string} template
 * @param {{keep?: string[]}} [options] - changing parts to leave in the system prompt (the tool path's
 *     examples line, which is the same every turn)
 * @returns {{system: string, fresh: string[]}} the system prompt, still to be filled in, and the placeholders
 *     of the parts the fresh block gives
 */
export function layoutPrompt(template, { keep = [] } = {}) {
    const moving = new Set(PARTS.filter(placeholder => !keep.includes(placeholder)));
    const named = new Set();
    const system = [];
    let noted = false;
    for (const line of (template ?? '').split('\n')) {
        let moved = false, note = false;
        const rest = line.replace(PLACEHOLDER, placeholder => {
            if (!moving.has(placeholder)) return placeholder;
            named.add(placeholder);
            moved = true;
            if (noted) return '';
            noted = note = true;
            return NOTE;
        });
        // What the line still says without them. An element they filled, left empty, says nothing either.
        const left = rest.replace(NOTE, '').replace(EMPTY_ELEMENT, '').trim();
        if (!moved) system.push(line);
        else if (left) system.push(rest);
        else if (note) system.push(line.match(/^\s*/)[0] + NOTE);
    }
    return { system: system.join('\n'), fresh: freshParts([...named]) };
}

/** The changing parts named in any of `lists`, once each, in the fresh block's order. */
export function freshParts(...lists) {
    return PARTS.filter(placeholder => lists.some(list => list.includes(placeholder)));
}

/**
 * Returns `messages` with the fresh block of `parts` after them, or `messages` itself when no part has
 * anything to give.
 * @param {object[]} messages - the conversation, left as it is
 * @param {string[]} parts - placeholders, as layoutPrompt gives them
 * @param {(placeholder: string) => Promise<string>} fill - what a part reads this turn
 * @param {{inWorld?: boolean}} [options] - whether the bot is in the world, to read its state
 */
export async function withFresh(messages, parts, fill, { inWorld = true } = {}) {
    const sections = [];
    for (const { name, heading } of SECTIONS) {
        const lines = [];
        for (const { placeholder, section, world } of CHANGING) {
            if (section !== name || !parts.includes(placeholder) || (world && !inWorld)) continue;
            const text = (await fill(placeholder)).trim();
            if (text) lines.push(text);
        }
        if (lines.length) sections.push([heading, ...lines].join('\n'));
    }
    if (!sections.length) return messages;
    return [...(messages || []), { role: 'user', content: sections.join('\n\n') }];
}

/** Whether a turn is a fresh block: sent this once, never kept. It starts with one of its sections' headings. */
export function isFreshTurn(turn) {
    return turn?.role === 'user' && typeof turn.content === 'string' &&
        SECTIONS.some(({ heading }) => turn.content.startsWith(heading));
}
