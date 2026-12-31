// The world in the page's meshing worker: the columns the bot's side sent (drawn_world.js), read a block at a time.
//
// It stands in for prismarine-viewer's own World (viewer/lib/world.js), which decodes the game's chunks and so needs
// the game data of every version in the page. The mesher (viewer/lib/models.js) and the worker round it
// (viewer/lib/worker.js) are the library's, and what they read of a world and of a block is what is here.
export const SECTION_CELLS = 16 * 16 * 16;
/** Air of every kind, as it is sent. */
export const AIR = Object.freeze({ name: 'air', props: {}, cube: false, clear: true });
/** A cell's place in its section: y by y, then z, then x. */
export const cellOf = pos => ((pos.y & 15) << 8) | ((pos.z & 15) << 4) | (pos.x & 15);

const keyOf = (x, z) => `${x},${z}`;

/** A block as the mesher reads it. It keeps the models it finds for the block on it, so there is one of each. */
function meshed({ name, props, cube, clear }) {
    // The mesher asks whether a flag such as `waterlogged` is set, so a flag is a yes or a no.
    const properties = Object.fromEntries(Object.entries(props).map(([key, value]) => [key, value === 'true' ? true : value === 'false' ? false : value]));
    return { name, type: name, isCube: cube, transparent: clear, metadata: Number(props.level ?? 0), getProperties: () => properties };
}

export class World {
    minY = 0;
    #columns = new Map();
    #blocks = new Map(); // a block as it was sent, in words -> as the mesher reads it
    #air = meshed(AIR);

    #meshed(sent) {
        const words = JSON.stringify(sent);
        if (!this.#blocks.has(words)) this.#blocks.set(words, meshed(sent));
        return this.#blocks.get(words);
    }

    addColumn(x, z, { minY, palette, cells, sections }) {
        this.minY = minY;
        this.#columns.set(keyOf(x, z), {
            minY,
            palette: palette.map(block => this.#meshed(block)),
            sections: sections.map(section => section && {
                cells: new Uint16Array(cells, section.nth * SECTION_CELLS * Uint16Array.BYTES_PER_ELEMENT, SECTION_CELLS), biomes: section.biomes,
            }),
        });
    }

    removeColumn(x, z) { this.#columns.delete(keyOf(x, z)); }

    getColumn(x, z) { return this.#columns.get(keyOf(x, z)); }

    #columnAt(pos) { return this.getColumn(Math.floor(pos.x / 16) * 16, Math.floor(pos.z / 16) * 16); }

    /** Puts a block down. The name is the library's: what it hands on as a state number is the block itself here. */
    setBlockStateId(pos, block) {
        const column = this.#columnAt(pos);
        const index = column ? (pos.y - column.minY) >> 4 : -1;
        if (!column || !(index in column.sections)) return false;
        const put = this.#meshed(block);
        let place = column.palette.indexOf(put);
        if (place < 0) place = column.palette.push(put) - 1;
        column.sections[index] ??= { cells: new Uint16Array(SECTION_CELLS), biomes: [] };
        column.sections[index].cells[cellOf(pos)] = place;
        return true;
    }

    getBlock(at) {
        const pos = at.floored();
        const column = this.#columnAt(pos);
        if (!column) return null;
        const section = column.sections[(pos.y - column.minY) >> 4];
        const block = section ? column.palette[section.cells[cellOf(pos)]] : this.#air;
        block.position = pos;
        block.biome = { name: section?.biomes[((pos.z & 15) >> 2) * 4 + ((pos.x & 15) >> 2)] };
        return block;
    }
}
