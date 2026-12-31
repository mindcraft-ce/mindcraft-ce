// The code of the page and of its meshing worker, put together from prismarine-viewer's source as it is installed
// (patches/ included) and the files in page/.
//
// The library comes with a page built in advance, which reads the game's chunks with game data of its own. Here the
// parts that do that give way to this folder's: the worker's world is page/world.js, and the only game data left is
// the colors of grass, leaves and water in each biome.
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const PAGE = fileURLToPath(new URL('./page/', import.meta.url));
const LIBRARY = path.dirname(require.resolve('prismarine-viewer/viewer/lib/viewer.js'));
// The version whose colors the mesher asks for by name (viewer/lib/models.js).
const COLORS_FROM = '1.16.2';

const forThePage = {
    name: 'for-the-page',
    setup(builder) {
        const inLibrary = importer => importer.startsWith(LIBRARY + path.sep);
        // How a texture or a file is loaded in a browser. The library's own build makes the same swap.
        builder.onResolve({ filter: /^\.\.?\/utils$/ }, ({ importer }) => (inLibrary(importer) ? { path: path.join(LIBRARY, 'utils.web.js') } : null));
        builder.onResolve({ filter: /^\.\/world$/ }, ({ importer }) => (inLibrary(importer) ? { path: path.join(PAGE, 'world.js') } : null));
        builder.onResolve({ filter: /^minecraft-data$/ }, () => ({ path: 'colors', namespace: 'colors' }));
        builder.onLoad({ filter: /.*/, namespace: 'colors' }, () => {
            const { tints } = require('minecraft-data')(COLORS_FROM);
            return { contents: `module.exports = () => ({ tints: ${JSON.stringify(tints)} });` };
        });
    },
};

async function bundle(entry, options = {}) {
    const { outputFiles: [script] } = await build({
        entryPoints: [entry],
        write: false, // kept in memory
        bundle: true,
        minify: true,
        platform: 'browser',
        // The library's files run in Node and in Electron as well, and ask where they are.
        define: { global: 'globalThis', 'globalThis.isElectron': 'false', __dirname: '""' },
        plugins: [forThePage],
        logLevel: 'silent', // what goes wrong is thrown
        ...options,
    });
    return script.text;
}

/** @returns {Promise<{page: string, worker: string}>} the two scripts */
export async function buildPageCode() {
    const [page, worker] = await Promise.all([
        bundle(path.join(PAGE, 'page.js'), { inject: [path.join(PAGE, 'three_global.js')] }),
        bundle(path.join(LIBRARY, 'worker.js')),
    ]);
    return { page, worker };
}
