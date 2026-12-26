// What the bot remembers round it, seen from above: the top block it saw in each column, the ways it walked and the
// places it knows. It is drawn on the MindServer page (docs/mindserver-page.md).
//
// Everything comes from memory: a column the bot never saw anything of stays empty, however well the server knows it.
// Memory is read a cube at a time from the top down, and only until each column has its block, with a rest between
// columns of cubes, so that a picture never holds the bot up.
import { AIR } from './cells.js';

/** The farthest a picture reaches from the bot, in blocks. */
export const MAX_RADIUS = 80;
const DEFAULT_RADIUS = 48;
const MAX_LINES = 1500;
const MAX_PLACES = 60;
const MAX_NAMES = 255; // names the picture can tell apart: one byte a column, and 0 for one never seen
const BUSY_MS = 5;

/**
 * @param {object} memory - the store (store.js)
 * @param {{x: number, y: number, z: number}} here - where the bot stands, the middle of the picture
 * @param {object} [options]
 * @param {number} [options.radius] - how far the picture reaches, 16 to MAX_RADIUS
 * @param {number|null} [options.top] - leaves out what is higher than this, to look into a cave or under a roof
 * @param {number} [options.minY] - the world's lowest block, and `options.height`, how many there are above it
 * @param {() => Promise<void>} [options.rest] - waited for whenever the reading has taken a few milliseconds
 * @returns {Promise<{x: number, z: number, size: number, names: string[], blocks: string, heights: string, seen: number,
 *   trail: number[][], places: object[]}>} the square's low corner and its side; `blocks`, a byte for each column, row by
 *   row from the north, 0 for one never seen and else the place in `names` counted from 1; `heights`, two bytes for
 *   each, the block's height; both in base64. `trail` is lines [x1, z1, x2, z2]
 */
export async function fromAbove(memory, here, { radius = DEFAULT_RADIUS, top = null, minY = -64, height = 384, now = () => performance.now(),
    rest = () => new Promise(resolve => setImmediate(resolve)) } = {}) {
    radius = Number.isFinite(radius) ? Math.min(MAX_RADIUS, Math.max(16, Math.round(radius))) : DEFAULT_RADIUS;
    const size = 2 * radius + 1;
    const x0 = Math.floor(here.x) - radius, z0 = Math.floor(here.z) - radius;
    const highest = Number.isFinite(top) ? Math.min(top, minY + height - 1) : minY + height - 1;
    const blocks = Buffer.alloc(size * size), heights = Buffer.alloc(2 * size * size);
    const names = [], numbers = new Map();
    const numberOf = name => {
        let number = numbers.get(name);
        if (number === undefined) {
            if (names.length < MAX_NAMES) names.push(name);
            numbers.set(name, number = Math.min(names.length, MAX_NAMES));
        }
        return number;
    };
    let seen = 0, began = now();

    for (let cx = x0 >> 4; cx <= (x0 + size - 1) >> 4; cx++) for (let cz = z0 >> 4; cz <= (z0 + size - 1) >> 4; cz++) {
        if (now() - began > BUSY_MS) { await rest(); began = now(); }
        let left = 256;
        const found = new Array(256).fill(null); // the top block of each column of this chunk: { y, name }
        for (let cy = highest >> 4; cy >= minY >> 4 && left > 0; cy--) {
            if (!memory.cells.hasCells(cx, cy, cz)) continue;
            // The cells come from the bottom up, so the last one seen in a column is this cube's highest.
            const tops = new Map();
            memory.cells.eachCell(cx, cy, cz, (x, y, z, name) => {
                if (name !== AIR && y <= highest) tops.set((z & 15) << 4 | (x & 15), { y, name });
            });
            for (const [column, block] of tops) if (!found[column]) { found[column] = block; left--; }
        }
        for (let column = 0; column < 256; column++) {
            const block = found[column];
            const x = cx * 16 + (column & 15) - x0, z = cz * 16 + (column >> 4) - z0;
            if (!block || x < 0 || z < 0 || x >= size || z >= size) continue;
            blocks[z * size + x] = numberOf(block.name);
            heights.writeInt16LE(block.y, 2 * (z * size + x));
            seen++;
        }
    }

    const inside = p => p.x >= x0 && p.x <= x0 + size && p.z >= z0 && p.z <= z0 + size;
    const places = memory.places.near(here, { maxDistance: 2 * radius, limit: MAX_PLACES })
        .map(({ name, kind, spot, min, max, told }) => ({ name: name ?? null, kind, told: Boolean(told),
            x: spot?.x ?? (min.x + max.x) / 2, z: spot?.z ?? (min.z + max.z) / 2 })).filter(inside);
    return { x: x0, z: z0, size, names, blocks: blocks.toString('base64'), heights: heights.toString('base64'), seen,
        trail: memory.trail.linesWithin({ x: x0, z: z0 }, { x: x0 + size, z: z0 + size }, { limit: MAX_LINES }), places };
}
