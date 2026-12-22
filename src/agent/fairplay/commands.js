// What fair play adds to what the model reads: a sentence on an empty-handed search.

// Messages CE's skills use when a search comes back empty.
const NOT_FOUND = /could not find|no [\w ]+ nearby|there is no [\w ]+ nearby/i;
// The same words where nothing was searched for in the world: an item not in a chest the bot opened or in its
// inventory, no free space beside the bot, a block it has just placed, the shores of water it faces. Looking
// round more can't help with those.
const NOT_A_SEARCH = /\bin (the|your|its) (chest|barrel|shulker_box|container|inventory|furnace)\b|\bin inventory\b|free space|placed for|\bshore\b/i;
const searchedInVain = line => NOT_FOUND.test(line) && !NOT_A_SEARCH.test(line);
export const SEARCH_HINT = ' (Fair play: you only know of things you can see or have seen. Finding none means none is in view or remembered, not that none exists. Explore to look, or use !recall for what you remember.)';
// With world memory off the bot remembers nothing out of view, and has no !recall.
export const SEARCH_HINT_NO_MEMORY = ' (Fair play: you only know of things you can see now. Finding none means none is in view, not that none exists. Explore to look.)';

/**
 * Under fair play "Could not find any sand" no longer means there is none, only that the bot hasn't
 * seen any. Left as is, the model tends to give up instead of exploring. This adds one sentence saying
 * so to a result. It runs in one place, where a result is handed to the model (the `RESULT` pipeline,
 * src/agent/turn/points.js), rather than in each of the twenty or so skills that word it their own way:
 * so on a command's result and on a tool's alike, and not on one nobody reads. `remembers` says whether
 * world memory is on, which decides whether the sentence can point at what the bot remembers.
 * @param {string|{text: string, message?: string}|any} result - a result's words, or a result that has them
 * @returns {typeof result} the same kind of thing
 */
export function withSearchHint(result, { remembers = false } = {}) {
    if (!result || (typeof result !== 'object' && typeof result !== 'string')) return result;
    const sentence = remembers ? SEARCH_HINT : SEARCH_HINT_NO_MEMORY;
    // The sentence follows the last line that searched in vain, so what comes after it (world memory's change
    // notes) stays on lines of its own.
    const hint = text => {
        if (typeof text !== 'string' || text.includes(sentence)) return text;
        const lines = text.split('\n');
        const last = lines.findLastIndex(searchedInVain);
        if (last < 0) return text;
        lines[last] += sentence;
        return lines.join('\n');
    };
    if (typeof result === 'string') return hint(result);
    const text = hint(result.text), message = hint(result.message);
    return text === result.text && message === result.message ? result : { ...result, text, message };
}
