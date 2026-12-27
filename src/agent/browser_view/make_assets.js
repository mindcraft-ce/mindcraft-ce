// Makes the assets of one game version, as a program of its own (assets.js starts it): it takes a second or two of
// work without a pause, which would hold up a bot that did it itself.
//   node src/agent/browser_view/make_assets.js <version> <folder>
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename as renameFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { buildBlockAssets } from './block_assets.js';
import { fetchClientJar } from './client_jar.js';

const TRIES = 10;

/**
 * Puts the atlas and the block models of a version in a folder, laid out as prismarine-viewer's `public/` is, since
 * its renderer asks for them by those paths. The folder appears whole or not at all.
 * @param {string} version - a game version
 * @param {string} folder
 * @param {object} [options]
 * @param {typeof globalThis.fetch} [options.fetch]
 * @param {typeof renameFile} [options.rename]
 * @param {number} [options.retryMs] - how long to wait before it is tried again to put the folder in place
 */
export async function makeAssets(version, folder, { fetch, rename = renameFile, retryMs = 250 } = {}) {
    const { atlas, blocks } = await buildBlockAssets(await fetchClientJar(version, { fetch }));
    await mkdir(path.dirname(folder), { recursive: true });
    const making = await mkdtemp(`${folder}-`);
    try {
        for (const [kind, name, content] of [['textures', `${version}.png`, atlas], ['blocksStates', `${version}.json`, JSON.stringify(blocks)]]) {
            await mkdir(path.join(making, kind));
            await writeFile(path.join(making, kind, name), content);
        }
        await putInPlace(making, folder, { rename, retryMs });
    } finally {
        await rm(making, { recursive: true, force: true });
    }
}

/** Gives the finished folder its name, unless another agent finished first: its set is as good. */
async function putInPlace(making, folder, { rename, retryMs }) {
    for (let tries = 1; ; tries++) {
        try {
            return await rename(making, folder);
        } catch (error) {
            if (existsSync(folder)) return;
            // Windows refuses it while a virus scanner, say, has one of the new files open.
            if (tries === TRIES) throw error;
            await delay(retryMs);
        }
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    const [version, folder] = process.argv.slice(2);
    await makeAssets(version, folder).catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
