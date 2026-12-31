// One picture that holds many textures, so that a whole section of the world is drawn in one go.
//
// prismarine-viewer has an atlas of its own, which gives every texture 16 by 16 pixels. Newer blocks have textures
// of 32 and 64, so here each keeps its size.
import { createCanvas, loadImage } from 'canvas';

const WIDTH = 1024;
// Round each texture its own edge goes on for a pixel: where two blocks meet, a graphics card may read just past it.
const EDGE = 1;

/**
 * @param {Object<string, Buffer>} images - PNGs by name. One taller than it is wide is an animation, frame under
 *   frame, of which the first is taken
 * @returns {Promise<{image: Buffer, places: Object<string, {u: number, v: number, su: number, sv: number}>}>} the
 *   picture as a PNG, and where in it each texture is: its corner and its size, as fractions of the picture's
 */
export async function packTextures(images) {
    const loaded = await Promise.all(Object.entries(images).map(async ([name, png]) => ({ name, image: await loadImage(png) })));
    // The largest first, so that each row is filled with tiles of about one height.
    const tiles = loaded.map(({ name, image }) => ({ name, image, size: Math.min(image.width, image.height) })).sort((a, b) => b.size - a.size);
    let x = 0, y = 0, rowHeight = 0;
    for (const tile of tiles) {
        const room = tile.size + 2 * EDGE;
        if (x + room > WIDTH) { x = 0; y += rowHeight; rowHeight = 0; }
        Object.assign(tile, { x: x + EDGE, y: y + EDGE });
        x += room;
        rowHeight = Math.max(rowHeight, room);
    }
    const height = 2 ** Math.ceil(Math.log2(y + rowHeight)); // a graphics card wants a power of two
    const canvas = createCanvas(WIDTH, height);
    const pen = canvas.getContext('2d');
    const places = {};
    for (const { name, image, size, x, y } of tiles) {
        const draw = (dx, dy) => pen.drawImage(image, 0, 0, size, size, x + dx, y + dy, size, size);
        for (const [dx, dy] of [[-EDGE, 0], [EDGE, 0], [0, -EDGE], [0, EDGE]]) draw(dx, dy);
        pen.clearRect(x, y, size, size);
        draw(0, 0);
        places[name] = { u: x / WIDTH, v: y / height, su: size / WIDTH, sv: size / height };
    }
    return { image: canvas.toBuffer('image/png'), places };
}
