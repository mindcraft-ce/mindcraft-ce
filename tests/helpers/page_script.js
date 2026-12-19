// Functions from the MindServer pages' inline scripts, for tests that run them without a browser.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

/**
 * The text of a page in src/mindcraft/public.
 * @param {string} page - its file name, like 'index.html'
 */
export function pageText(page) {
    return readFileSync(new URL(`../../src/mindcraft/public/${page}`, import.meta.url), 'utf8');
}

/**
 * The source of one function declared in a page's script, `function name(...) {...}` or `async function`.
 * The end is found by parsing, not by counting braces, so braces inside strings and templates don't matter.
 * @param {string} html - the page's text
 * @param {string} name - the function's name
 */
export function functionSource(html, name) {
    const start = html.search(new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`));
    if (start < 0) throw new Error(`The page declares no function ${name}`);
    for (let end = html.indexOf('}', start); end >= 0; end = html.indexOf('}', end + 1)) {
        const source = html.slice(start, end + 1);
        try {
            new vm.Script(`(${source})`);
            return source;
        } catch { /* not the end of it yet */ }
    }
    throw new Error(`The function ${name} never ends`);
}

/**
 * Page functions made to run here. Each name they use that is not their own is looked up in `scope` first,
 * so a test passes stand-ins for the page's other functions, its elements and its state there. A plain
 * assignment to a name in `scope` changes it there, as the page's own `let` would change.
 * @param {string} html - the page's text
 * @param {string[]} names - the functions to take from it
 * @param {object} scope - stand-ins for what they use
 * @returns {object} the functions by name, which also join `scope`, so they can call one another
 */
export function pageFunctions(html, names, scope) {
    const sources = names.map(name => functionSource(html, name));
    // a sloppy-mode `with` puts the stand-ins in front of the globals, in this realm, so values the
    // functions make compare as equal to values the test makes
    const make = new Function('scope', `with (scope) { return { ${sources.map((source, i) => `${names[i]}: ${source}`).join(',\n')} }; }`);
    const made = make(scope);
    Object.assign(scope, made);
    return made;
}
