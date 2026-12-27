// What the browser view draws blocks with, made from a game client: an atlas of the block textures, and the models
// of every block's states with each face's place in the atlas.
//
// prismarine-viewer builds the models (its modelsBuilder.js, which puts a model together from its parents). It was
// written for the game's older model files, so what the newer ones say in another way is put in those terms first.
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';
import { packTextures } from './atlas.js';
import { addBuiltInShapes } from './built_in_shapes.js';

const require = createRequire(import.meta.url);
const { prepareBlocksStates } = require('prismarine-viewer/viewer/lib/modelsBuilder.js');

const WANTED = /^assets\/minecraft\/(blockstates|models\/block|textures\/block|textures\/entity\/(?:chest|shulker))\/([^/]+)\.(json|png)$/;
const MISSING = 'missing_texture';

/**
 * @param {Buffer} jar - a game client's jar
 * @returns {Promise<{atlas: Buffer, blocks: object}>} the atlas as a PNG, and the block states by block name, as
 *   prismarine-viewer's mesher reads them
 */
export async function buildBlockAssets(jar) {
    const client = readClient(jar);
    addBuiltInShapes(client);
    const { blockstates, models, textures } = client;
    textures[MISSING] = await readFile(require.resolve('prismarine-viewer/viewer/lib/missing_texture.png'));
    const { image, places } = await packTextures(textures);
    // A texture the client doesn't have is drawn as the missing one, as the game does.
    const placeOf = new Proxy(places, { get: (all, name) => all[name] ?? all[MISSING] });
    const blocks = prepareBlocksStates({ blocksStates: blockstates, blocksModels: models }, { json: { textures: placeOf } });
    return { atlas: image, blocks };
}

/** A client's block states, block models and textures, by name. A chest's pictures go by `chest/normal` and the like. */
function readClient(jar) {
    const blockstates = {}, models = {}, textures = {};
    for (const [path, bytes] of Object.entries(unzipSync(jar, { filter: ({ name }) => WANTED.test(name) }))) {
        const [, folder, name] = WANTED.exec(path);
        const json = () => JSON.parse(strFromU8(bytes));
        if (folder === 'blockstates') blockstates[name] = json();
        else if (folder === 'models/block') models[name] = inOlderTerms(json());
        else if (path.endsWith('.png')) textures[folder === 'textures/block' ? name : `${folder.split('/').at(-1)}/${name}`] = Buffer.from(bytes);
    }
    return { blockstates, models, textures };
}

/** A block model as the game's older versions wrote them. */
function inOlderTerms(model) {
    const { textures, elements } = model;
    return {
        ...model,
        // A texture may come with how it is drawn: { sprite, force_translucent }.
        ...textures && { textures: Object.fromEntries(Object.entries(textures).map(([key, texture]) => [key, texture.sprite ?? texture])) },
        ...elements && { elements: elements.map(element => ({ ...element, ...element.rotation && { rotation: aboutOneAxis(element.rotation) } })) },
    };
}

/**
 * A turn about one axis, which is all the mesher knows. The newest models may give an angle for each axis. The one
 * that uses it (a hanging sign's slant) turns half way round about x and z, which together is half a turn about y.
 */
function aboutOneAxis({ x = 0, y = 0, z = 0, ...rotation }) {
    if (rotation.axis) return rotation;
    if (Math.abs(x) === 180 && Math.abs(z) === 180) return { axis: 'y', angle: 180 - y, ...rotation };
    const [axis, angle] = Object.entries({ x, y, z }).find(([, turned]) => turned) ?? ['y', 0];
    return { axis, angle, ...rotation };
}
