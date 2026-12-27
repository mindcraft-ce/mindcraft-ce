// What a module is: a manifest, checked when it is defined so a mistake in one is found at load.

/**
 * What a module's `index.js` exports.
 * @typedef {object} Manifest
 * @property {string} name - lower case with underscores; where a setting turns the module on, the setting's name
 * @property {string} [about] - one line on what it does, for the listing
 * @property {(config: object, profile: object) => boolean} [enabled] - whether it runs for this agent. Left out,
 *   it always runs
 * @property {string[]} [shares] - files of the module's folder that code outside it may import, besides its
 *   `index.js` and its `points.js`: ones that keep nothing and set nothing up (what a setting means, what a
 *   block is). Everything else in the folder is the module's own
 * @property {string[]} [settings] - the settings, and keys of the profile, the module goes by for as long as it is set
 *   up: when one changes while the agent runs, the module is set up afresh (the kernel's `renew`). One it reads
 *   each time it needs it, from `ctx.config` or the settings, is not listed
 * @property {string[]} [follows] - the modules whose answer at a slot this one asks for once and keeps: when one of
 *   them is set up afresh, so is this one
 * @property {boolean} [onlyWatches] - it has no part in anything the bot does, so a change of its settings is taken up in
 *   the middle of an action, where another module's waits for the end of it
 * @property {(ctx: object) => any} setup - attaches the module through `ctx`. Not async: an agent's modules are
 *   all set up before its bot's first tick. What it returns is kept as the module's handle
 */

const KEYS = new Set(['name', 'about', 'enabled', 'shares', 'settings', 'follows', 'onlyWatches', 'setup']);
const checked = new WeakSet();

/**
 * Checks a manifest and freezes it.
 * @param {Manifest} manifest
 * @returns {Readonly<Manifest>}
 */
export function defineModule(manifest) {
    if (checked.has(manifest)) return manifest;
    if (!manifest || typeof manifest !== 'object') throw new TypeError('a module is an object: { name, enabled, setup }');
    const { name } = manifest;
    if (typeof name !== 'string' || !/^[a-z][a-z0-9_]*$/.test(name))
        throw new TypeError(`a module's name is lower case letters, digits and underscores, starting with a letter: got ${JSON.stringify(name)}`);
    const stray = Object.keys(manifest).filter(key => !KEYS.has(key));
    if (stray.length) throw new TypeError(`module "${name}" has ${stray.map(key => `"${key}"`).join(', ')}, which no module has (it may have: ${[...KEYS].join(', ')})`);
    if (typeof manifest.setup !== 'function') throw new TypeError(`module "${name}" needs a setup(ctx) function`);
    if (manifest.enabled !== undefined && typeof manifest.enabled !== 'function') throw new TypeError(`module "${name}": enabled is a function of the settings and the profile`);
    if (manifest.about !== undefined && typeof manifest.about !== 'string') throw new TypeError(`module "${name}": about is a line of text`);
    if (manifest.onlyWatches !== undefined && typeof manifest.onlyWatches !== 'boolean') throw new TypeError(`module "${name}": onlyWatches is true or false`);
    const { shares } = manifest;
    if (shares !== undefined && (!Array.isArray(shares) || shares.some(file => typeof file !== 'string' || !/^[\w./-]+\.js$/.test(file) || file.includes('..'))))
        throw new TypeError(`module "${name}": shares is a list of files in the module's folder, by name`);
    for (const key of ['settings', 'follows'])
        if (manifest[key] !== undefined && (!Array.isArray(manifest[key]) || manifest[key].some(each => typeof each !== 'string')))
            throw new TypeError(`module "${name}": ${key} is a list of names`);
    const lists = ['shares', 'settings', 'follows'].filter(key => manifest[key]).map(key => [key, Object.freeze([...manifest[key]])]);
    const frozen = Object.freeze({ ...manifest, ...Object.fromEntries(lists) });
    checked.add(frozen);
    return frozen;
}
