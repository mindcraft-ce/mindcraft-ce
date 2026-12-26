// Players' names in what the server says.

/**
 * Whose name a text starts with: the longest that fits, and never a part of a longer word, so "Andy2 drowned" is not
 * Andy's and "Cool Guy 77 drowned" is not Cool Guy's.
 * @param {string} text
 * @param {string[]} names
 * @returns {string|null}
 */
export function nameAtStart(text, names) {
    return names.filter(name => name && text.startsWith(name) && !/^[\p{L}\p{N}_]/u.test(text.slice(name.length)))
        .reduce((longest, name) => (name.length > (longest?.length ?? 0) ? name : longest), null);
}
