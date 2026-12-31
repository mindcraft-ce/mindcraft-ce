// The bot's world as the page draws it: each block by its name and state, with what the mesher asks of it.
//
// The page is told of blocks, never of state numbers, so it needs no game data of its own and is the same for every
// game version. page/world.js reads back what is made here.
import blockFactory from 'prismarine-block';
import { editionOf } from '../edition/index.js';
import { scanSection } from '../perception/block_scan.js';
import { AIR, SECTION_CELLS, cellOf } from './page/world.js';

const FULL_CUBE = [0, 0, 0, 1, 1, 1];
const AIRS = new Set(['air', 'cave_air', 'void_air']);

/**
 * @typedef {object} DrawnBlock
 * @property {string} name
 * @property {Object<string, string>} props - its state
 * @property {boolean} cube - whether it fills its cell
 * @property {boolean} clear - whether what is behind it shows
 */

/**
 * What prismarine-viewer's WorldView reads of a bot's world, answering with drawn blocks.
 * @param {object} bot - `bot.world` is read at each call, since a change of dimension puts another there
 */
export function drawnWorldOf(bot) {
    const { registry } = bot;
    const edition = editionOf(registry);
    const Block = blockFactory(registry);
    const blocks = new Map(); // state number -> DrawnBlock

    /** @returns {DrawnBlock} */
    function blockOf(stateId) {
        let block = blocks.get(stateId);
        if (!block) blocks.set(stateId, block = describe(stateId));
        return block;
    }

    function describe(stateId) {
        const drawn = edition.drawnState(registry, stateId);
        if (!drawn || AIRS.has(drawn.name)) return AIR;
        const { shapes, transparent } = Block.fromStateId(stateId, 0);
        return { ...drawn, cube: shapes?.length === 1 && FULL_CUBE.every((side, i) => shapes[0][i] === side), clear: Boolean(transparent) };
    }

    /**
     * A chunk column to send. `palette` has the blocks it holds, each once, and `cells` each cell's place in it, for
     * the sections that aren't all air, one after another: one run of numbers, since a socket takes only so many in a
     * message. `sections` says for each section, from the bottom up, which of those is its own, and the biome of each of
     * its 4 by 4 columns, or null for air.
     */
    function encode(column, baseX, baseZ) {
        const palette = [AIR], places = new Map([[AIR, 0]]);
        const { minY } = column;
        const filled = [];
        const sections = Array.from({ length: column.worldHeight >> 4 }, (_, i) => {
            let cells = null;
            scanSection(edition, column, 0, (minY >> 4) + i, 0, minY, stateId => blockOf(stateId) !== AIR, (x, y, z, stateId) => {
                const block = blockOf(stateId);
                if (!places.has(block)) places.set(block, palette.push(block) - 1);
                cells ??= new Uint16Array(SECTION_CELLS);
                cells[cellOf({ x, y, z })] = places.get(block);
            });
            return cells && { nth: filled.push(cells) - 1, biomes: biomesOf(baseX, minY + i * 16, baseZ) };
        });
        const cells = new Uint16Array(filled.length * SECTION_CELLS);
        filled.forEach((section, nth) => cells.set(section, nth * SECTION_CELLS));
        return { minY, palette, cells, sections };
    }

    function biomesOf(baseX, baseY, baseZ) {
        return Array.from({ length: 16 }, (_, i) => registry.biomes[bot.world.getBiome({ x: baseX + (i & 3) * 4, y: baseY + 8, z: baseZ + (i >> 2) * 4 })]?.name);
    }

    return {
        blockOf,
        async getColumnAt(pos) {
            const column = await bot.world.getColumnAt(pos);
            const encoded = column && encode(column, pos.x, pos.z);
            return encoded ? { toJson: () => encoded } : null;
        },
    };
}
