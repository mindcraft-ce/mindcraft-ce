// What generated code prints, as text. console.log there is log(bot, ...), and what it writes is all the model sees of
// its run, so every value counts, and an object has to say more than "[object Object]".
import { makeCompartment } from './lockdown.js';

// Runs inside a compartment, so it uses nothing from outside itself.
function printed(values) {
    const MOST = 2000; // values in one object: game data has hundreds of thousands, and nobody reads those
    const textOf = value => {
        if (typeof value === 'function') return `[function ${value.name}]`;
        if (typeof value !== 'object' || value === null) return String(value);
        // A position or an error says itself better than its fields do.
        const own = Array.isArray(value) ? '' : String(value);
        if (own && !/^\[object .*\]$/.test(own)) return own;
        let left = MOST;
        return JSON.stringify(value instanceof Map || value instanceof Set ? [...value] : value, (key, part) => {
            if (left-- <= 0) throw new Error('too long');
            return typeof part === 'bigint' ? String(part) : part;
        }) ?? own;
    };
    return values.map(value => {
        try { return textOf(value); } catch { return '[an object that can\'t be printed]'; }
    }).join(' ');
}

/**
 * Makes the `log` generated code is given: log(bot, ...values), which writes the values on one line through `write`.
 * They are turned into text in a compartment, by code that sees of them what generated code sees: the host itself would
 * read past what is kept from that code, and print it. Needs lockdown() to have run.
 */
export function makeLog(write) {
    const log = makeCompartment({ write }).evaluate(`((bot, ...values) => { write((${printed})(values)); })`);
    return globalThis.harden(log);
}
