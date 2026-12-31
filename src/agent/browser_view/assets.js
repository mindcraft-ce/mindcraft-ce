// The block models and textures a game version is drawn with: prismarine-viewer's own where it has them, and for any
// other version made from the game's client the first time they are wanted, and kept.
import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
/** What prismarine-viewer serves: the assets of the versions it has, and the textures of mobs. */
export const LIBRARY_FILES = path.join(path.dirname(require.resolve('prismarine-viewer/package.json')), 'public');
const { supportedVersions } = require('prismarine-viewer/viewer/lib/version.js');

// The number goes up when what is made changes, so that a set made before is not taken for the new one.
const KEPT_IN = path.join('server_data', 'browser_view', 'assets-1');
const MAKER = fileURLToPath(new URL('./make_assets.js', import.meta.url));

const run = promisify(execFile);
const makeApart = (version, folder) => run(process.execPath, [MAKER, version, folder]).catch(error => {
    throw new Error(error.stderr?.trim() || error.message);
});

const isThere = file => access(file).then(() => true, () => false);

/**
 * @param {string} version - a game version
 * @param {object} [options]
 * @param {string} [options.folder] - where the sets made here are kept
 * @param {(version: string, folder: string) => Promise<void>} [options.make] - makes one (make_assets.js)
 * @returns {Promise<{root: string, name: string, problem?: string}>} the folder that holds `textures/<name>.png` and
 *   `blocksStates/<name>.json`. `problem` says why they are not the version's own, when they could not be made
 */
export async function assetsFor(version, { folder = KEPT_IN, make = makeApart } = {}) {
    if (supportedVersions.includes(version)) return { root: LIBRARY_FILES, name: version };
    const root = path.resolve(folder, version);
    try {
        if (!await isThere(root)) await make(version, root);
        return { root, name: version };
    } catch (error) {
        const name = supportedVersions.at(-1);
        return { root: LIBRARY_FILES, name, problem: `The block models of Minecraft ${version} could not be made (${error.message}). Blocks are drawn as in ${name}, and newer ones as missing.` };
    }
}
