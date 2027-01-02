// A model may end one argument of a tool call with a closing tag and write the next ones after it, all in the text of the
// first: 'Get wood.</objective>\n<parameter name="briefing">Two logs are enough.' Here such a call becomes what it means.

/** A value as the tool's schema has it there, or the text where it can't be read as that. */
function readAs(type, text) {
    if (!type || type === 'string') return text;
    try { return JSON.parse(text); }
    catch { return text; }
}

/**
 * A call's arguments with those apart that were written into the text of another. One that was given properly stays as it
 * is, and so does text that only looks a little like it: a closing tag of one of the tool's arguments has to stand right
 * before the next one's opening tag, or at the very end.
 * @param {object} given
 * @param {object} [schema] - the tool's `parameters`
 * @returns {object} `given` itself when there is nothing to take apart
 */
export function takeArgumentsApart(given, schema) {
    const known = schema?.properties ?? {}, any = Object.keys(known).filter(name => /^\w+$/.test(name)).join('|');
    if (!any || !given || typeof given !== 'object') return given;
    const seam = new RegExp(`</(?:${any}|parameter)>\\s*(?:<(?:parameter name="(${any})"|(${any})"?)>|$)`);
    const texts = {}, found = {};
    for (const [name, value] of Object.entries(given)) {
        if (typeof value !== 'string' || !known[name] || !seam.test(value)) continue;
        // The text before the first seam, then for each seam the name in either form of its tag, and the text after it.
        const [own, ...rest] = value.split(seam);
        texts[name] = own.trim();
        for (let i = 0; i < rest.length; i += 3) {
            const next = rest[i] ?? rest[i + 1];
            if (next && given[next] === undefined) found[next] ??= readAs(known[next].type, rest[i + 2].trim());
        }
    }
    return Object.keys(texts).length ? { ...given, ...texts, ...found } : given;
}
