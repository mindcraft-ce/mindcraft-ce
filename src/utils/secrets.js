// Keeps keys and passwords out of what is written down or shown: a run's trace, the page's live log, a bot's output.
import { readFileSync } from 'node:fs';

/** What a secret is written as. */
export const SECRET = '[secret]';

/**
 * Makes the function that takes secrets out of text. Each secret is looked for as it is and as JSON writes
 * it, since most text is checked after it has been made into a JSON line. Values shorter than 8 characters
 * are left alone: a short value is no key, and replacing it would eat ordinary words.
 * @param {string[]} secrets
 * @returns {(text: string) => string}
 */
export function scrubber(secrets = []) {
    const values = new Set();
    for (const secret of secrets) {
        if (typeof secret !== 'string' || secret.length < 8) continue;
        values.add(secret);
        values.add(JSON.stringify(secret).slice(1, -1));
    }
    // Longest first, so a secret that contains another is replaced whole.
    const ordered = [...values].sort((a, b) => b.length - a.length);
    if (!ordered.length) return text => text;
    return text => {
        for (const value of ordered) if (text.includes(value)) text = text.replaceAll(value, SECRET);
        return text;
    };
}

// Field names that hold a credential, in settings or a profile.
const SECRET_FIELD = /key|token|secret|password|authorization/i;
// The login in an address: what stands between `://` and `@`.
const ADDRESS_LOGIN = /\b([a-z][a-z0-9+.-]*:\/\/)[^/\s@"']+@/gi;

/**
 * A copy of a settings or profile object with every credential field's value replaced, at any depth. A
 * snapshot is for knowing how a run was set up; what its keys were is nobody's business.
 * @param {*} value
 */
export function withoutSecretFields(value) {
    if (Array.isArray(value)) return value.map(withoutSecretFields);
    // An address can carry a login (`https://name:password@host`), under any field name.
    if (typeof value === 'string') return value.replace(ADDRESS_LOGIN, `$1${SECRET}@`);
    if (!value || typeof value !== 'object') return value;
    const copy = {};
    for (const [name, inner] of Object.entries(value)) {
        // Under a credential's name, a text or anything that could hold one (a list of keys, say) goes whole.
        // A number or a switch under such a name (`max_tokens`) is a setting and stays.
        const holdsSecret = (typeof inner === 'string' && inner) || (inner && typeof inner === 'object');
        copy[name] = SECRET_FIELD.test(name) && holdsSecret ? SECRET : withoutSecretFields(inner);
    }
    return copy;
}

/**
 * Every value that must never be written down or shown: what keys.json holds, what the environment holds under a
 * name that says it is a credential, and what the settings or a profile hold under one.
 * @param {...object} configs - settings and profiles
 * @returns {string[]}
 */
export function knownSecrets(...configs) {
    const secrets = [];
    try {
        const keys = JSON.parse(readFileSync('./keys.json', 'utf8'));
        for (const value of Object.values(keys)) if (typeof value === 'string') secrets.push(value);
    } catch { /* no keys.json: the keys are in the environment */ }
    for (const [name, value] of Object.entries(process.env))
        if (/(KEY|TOKEN|SECRET|PASSWORD)$/i.test(name) && value) secrets.push(value);
    const look = (value, named) => {
        if (typeof value === 'string') {
            // A key can be given as `env:<NAME>`, for an environment variable of any name.
            const text = named && value.startsWith('env:') ? process.env[value.slice(4)] : value;
            if (named && text) secrets.push(text);
        } else if (value && typeof value === 'object')
            for (const [name, inner] of Object.entries(value)) look(inner, named || (!Array.isArray(value) && SECRET_FIELD.test(name)));
    };
    for (const config of configs) look(config, false);
    return secrets;
}
