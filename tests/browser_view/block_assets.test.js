// What the browser view draws blocks with, made from a game client: one picture that holds every block texture, and
// each block's models, with where in that picture each face finds its texture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { needsViewerPackages } from '../helpers/viewer_packages.js';

const options = { skip: needsViewerPackages };
const { buildBlockAssets } = needsViewerPackages ? {} : await import('../../src/agent/browser_view/block_assets.js');
const { packTextures } = needsViewerPackages ? {} : await import('../../src/agent/browser_view/atlas.js');
const { png, smallClientJar, SMALL_CLIENT } = needsViewerPackages ? {} : await import('../helpers/small_client.js');
const { loadImage, createCanvas } = needsViewerPackages ? {} : await import('canvas');

/** The color in the middle of the piece of the atlas a face is drawn with. */
async function colorOf(assets, texture) {
    const image = await loadImage(assets.atlas);
    const canvas = createCanvas(image.width, image.height);
    const pen = canvas.getContext('2d');
    pen.drawImage(image, 0, 0);
    const at = [(texture.u + texture.su / 2) * image.width, (texture.v + texture.sv / 2) * image.height];
    return '#' + [...pen.getImageData(Math.floor(at[0]), Math.floor(at[1]), 1, 1).data.slice(0, 3)].map(part => part.toString(16).padStart(2, '0')).join('');
}
const upFace = variant => variant.model.elements[0].faces.up.texture;

test('each face is given its own texture\'s place in the atlas', options, async () => {
    const assets = await buildBlockAssets(smallClientJar());
    assert.equal(await colorOf(assets, upFace(assets.blocks.stone.variants[''][0])), '#808080');
    assert.equal(await colorOf(assets, upFace(assets.blocks.lamp.variants['lit=true'])), '#ffff00');
    assert.equal(assets.blocks.stone.variants[''][1].y, 180, 'a variant keeps its turn');
});

test('a texture named with how it is drawn is read by its name', options, async () => {
    const assets = await buildBlockAssets(smallClientJar());
    assert.equal(await colorOf(assets, upFace(assets.blocks.glass.variants[''])), '#ffffff');
});

test('a texture larger than 16 pixels keeps its detail, and an animated one is its first frame', options, async () => {
    const assets = await buildBlockAssets(smallClientJar());
    const { width, height } = await loadImage(assets.atlas);
    const lamp = upFace(assets.blocks.lamp.variants['lit=true']);
    assert.deepEqual([lamp.su * width, lamp.sv * height], [32, 32]);
});

test('a texture\'s edge goes on a pixel past it, so that no other texture shows at the seam of two blocks', options, async () => {
    const { image, places } = await packTextures({ red: png(16, 16, '#ff0000'), blue: png(16, 16, '#0000ff') });
    const { width, height } = await loadImage(image);
    const { u, v, su, sv } = places.red;
    const oneOut = { u: u - 1 / width, v: v - 1 / height, su: su + 2 / width, sv: sv + 2 / height };
    for (const corner of [[0.5, 0], [0, 0.5], [0.5, 1], [1, 0.5]]) {
        const at = { u: oneOut.u + corner[0] * (oneOut.su - 1 / width), v: oneOut.v + corner[1] * (oneOut.sv - 1 / height), su: 1 / width, sv: 1 / height };
        assert.equal(await colorOf({ atlas: image }, at), '#ff0000', `${corner}`);
    }
});

test('a block nobody has a model for is drawn with the missing texture', options, async () => {
    const assets = await buildBlockAssets(smallClientJar());
    assert.ok(upFace(Object.values(assets.blocks.missing_texture.variants)[0]).su > 0);
});

test('a model that names a texture the client lacks is drawn with the missing texture, not left out', options, async () => {
    const { 'textures/block/stone.png': _gone, ...rest } = SMALL_CLIENT;
    const assets = await buildBlockAssets(smallClientJar(rest));
    const missing = upFace(Object.values(assets.blocks.missing_texture.variants)[0]);
    assert.deepEqual(upFace(assets.blocks.stone.variants[''][0]), missing);
});

test('a sign hung at a slant, turned about three axes at once, is one turn about the upright axis', options, async () => {
    const files = { ...SMALL_CLIENT, 'models/block/stone.json': { textures: { all: 'minecraft:block/stone' },
        elements: [{ from: [0, 0, 0], to: [16, 16, 0], rotation: { x: 180, y: -67.5, z: -180, origin: [8, 0, 8] }, faces: { north: { texture: '#all' } } }] } };
    const assets = await buildBlockAssets(smallClientJar(files));
    assert.deepEqual(assets.blocks.stone.variants[''][0].model.elements[0].rotation, { axis: 'y', angle: 247.5, origin: [8, 0, 8] });
});

/** The variant a block in this state is drawn with, found as the mesher finds it. */
const variantOf = (block, props) => Object.entries(block.variants).find(([when]) =>
    when.split(',').filter(Boolean).every(pair => { const [key, value] = pair.split('='); return !(key in props) || props[key] === value; }))[1];

test('a chest, which the game draws without a model, is a box in its own colors, with its lock to the front', options, async () => {
    const { blocks, atlas } = await buildBlockAssets(smallClientJar());
    const chest = variantOf(blocks.chest, { facing: 'south', type: 'single' });
    assert.equal(chest.y ?? 0, 0);
    const [body, lid, lock] = chest.model.elements;
    assert.deepEqual([body.from, body.to, lid.to], [[1, 0, 1], [15, 10, 15], [15, 14, 15]]);
    assert.equal(lock.to[2], 16, 'the lock stands out to the south, the way the model faces before it is turned');
    for (const side of ['up', 'north', 'south']) assert.equal(await colorOf({ atlas }, body.faces[side].texture), '#aa7722');
    assert.deepEqual(['north', 'east', 'west'].map(facing => variantOf(blocks.chest, { facing, type: 'single' }).y), [180, 270, 90]);
});

test('the halves of a double chest meet, and an ender chest and a shulker box have their own pictures', options, async () => {
    const { blocks, atlas } = await buildBlockAssets(smallClientJar());
    const half = type => variantOf(blocks.chest, { facing: 'south', type }).model.elements[0];
    assert.deepEqual([half('left').from[0], half('left').to[0], half('right').from[0], half('right').to[0]], [0, 15, 1, 16]);
    assert.equal(await colorOf({ atlas }, half('left').faces.up.texture), '#bb7722');
    assert.equal(await colorOf({ atlas }, half('right').faces.up.texture), '#cc7722');
    assert.equal(await colorOf({ atlas }, variantOf(blocks.ender_chest, { facing: 'north' }).model.elements[0].faces.up.texture), '#224444');
    const box = variantOf(blocks.red_shulker_box, { facing: 'up' });
    assert.equal(await colorOf({ atlas }, box.model.elements[0].faces.north.texture), '#dd0000');
    assert.deepEqual(box.model.elements.at(-1).to, [16, 16, 16]);
});
