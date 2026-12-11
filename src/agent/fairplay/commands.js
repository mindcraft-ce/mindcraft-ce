// What fair play adds to what the model reads: a sentence on an empty-handed search.

// Messages CE's skills use when a search comes back empty.
const NOT_FOUND = /could not find|no [\w ]+ nearby|there is no [\w ]+ nearby/i;
// The same words where nothing was searched for in the world: an item not in a chest the bot opened or in its
// inventory, no free space beside the bot, a block it has just placed, the shores of water it faces. Looking
// round more can't help with those.
const NOT_A_SEARCH = /\bin (the|your|its) (chest|barrel|shulker_box|container|inventory|furnace)\b|\bin inventory\b|free space|placed for|\bshore\b/i;
const searchedInVain = line => NOT_FOUND.test(line) && !NOT_A_SEARCH.test(line);
export const SEARCH_HINT_NO_MEMORY = ' (Fair play: you only know of things you can see now. Finding none means none is in view, not that none exists. Explore to look.)';

/**
 * Under fair play "Could not find any sand" no longer means there is none, only that the bot can't see
 * any. Left as is, the model tends to give up instead of exploring. This adds one sentence saying so to an
 * action's result. It runs in one place, the action runner, rather than in each of the twenty or so
 * skills that word it their own way.
 */
export function withSearchHint(result) {
    if (!result || typeof result !== 'object') return result;
    const sentence = SEARCH_HINT_NO_MEMORY;
    const hint = text => (typeof text === 'string' && text.split('\n').some(searchedInVain) && !text.includes(sentence) ? text + sentence : text);
    const text = hint(result.text), message = hint(result.message);
    return text === result.text && message === result.message ? result : { ...result, text, message };
}
