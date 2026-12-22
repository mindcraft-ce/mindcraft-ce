// Modules of the user's own, named in the `extra_modules` setting.
//
// The setting holds names, never paths: an agent's settings arrive over the MindServer's socket, and a path there
// would let whoever supplies them make the process import any file. Each name is looked for in one folder
// (`extra_modules/` at the repository's root, which is not committed), as `<name>/index.js` or `<name>.js`, whose
// default export is the module's manifest.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defineModule } from './module.js';

/** The one folder extra modules are loaded from. */
export const EXTRA_MODULES_DIR = fileURLToPath(new URL('../../../extra_modules/', import.meta.url));

/**
 * The manifests of the extra modules named, in the order named. Any name that is not a plain name, or that has no
 * file, or whose file exports no manifest, is an error: a module asked for is never passed over.
 * @param {string[]} [names] - the `extra_modules` setting
 * @param {object} [options]
 * @param {string} [options.dir] - the folder to look in
 * @returns {Promise<import('./module.js').Manifest[]>}
 */
export async function loadExtraModules(names = [], { dir = EXTRA_MODULES_DIR } = {}) {
    if (!Array.isArray(names)) throw new TypeError('The extra_modules setting is a list of names');
    const manifests = [];
    for (const name of names) {
        if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name))
            throw new Error(`extra_modules: ${JSON.stringify(name)} is not a module's name (letters, digits, "_" and "-"; a name, not a path)`);
        const file = [path.join(dir, name, 'index.js'), path.join(dir, `${name}.js`)].find(candidate => existsSync(candidate));
        if (!file) throw new Error(`extra_modules: no "${name}" in ${dir} (looked for ${name}/index.js and ${name}.js)`);
        const loaded = await import(pathToFileURL(file).href);
        try { manifests.push(defineModule(loaded.default)); }
        catch (error) { throw new Error(`extra_modules: "${name}" does not export a module as its default: ${error.message}`, { cause: error }); }
    }
    return manifests;
}
