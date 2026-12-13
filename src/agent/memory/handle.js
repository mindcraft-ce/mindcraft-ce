// What code outside src/agent/memory/ may ask of the memory open for an agent.
//
// The handle (`agent.worldMemory`, made by installWorldMemory) answers a short list of questions about what the
// bot remembers. The store and the recorder behind it are memory's own and change shape freely, so the handle
// keeps them under keys that only memory's files hold: a module elsewhere asks a question rather than reaching
// into a layer. While no world is open (before the first spawn) each question answers as if nothing were
// remembered, so a caller treats "not yet" and "nothing there" alike.

/** The handle's key for the store open for this world (store.js). */
export const STORE = Symbol('world memory store');
/** The handle's key for the recorder filling it (recorder.js). */
export const RECORDER = Symbol('world memory recorder');

/** The store open for an agent's world, or null. For memory's own files and its tests. */
export const storeOf = agent => agent?.worldMemory?.[STORE] ?? null;
/** The recorder filling it, or null. For memory's own files and its tests. */
export const recorderOf = agent => agent?.worldMemory?.[RECORDER] ?? null;

const NONE = Object.freeze([]);

/**
 * The questions, as properties to put on a handle. Each asks whatever store and recorder the handle holds at
 * the time, so the answers follow the bot into a new world or dimension.
 * @param {object} handle - the handle the store and recorder are kept on
 */
export function memoryQuestions(handle) {
    const cells = () => handle[STORE]?.cells ?? null;
    const things = () => handle[STORE]?.things ?? null;
    return {
        /** Whether a world's memory is open: false before the first spawn. */
        get isOpen() { return Boolean(handle[STORE]); },
        /** The folder the open world's memory is kept in, for a module that keeps a file of its own beside it. */
        get dir() { return handle[STORE]?.dir ?? null; },

        // ---- Blocks ----

        /** The block remembered at a cell: a name, 'air' (seen empty), or null (never seen). */
        blockAt: (x, y, z) => cells()?.read(x, y, z) ?? null,
        /** Whether a cell lies in air the bot looked through, `depth` cells above or below what it saw. */
        seenOpen: (x, y, z, depth = 0) => cells()?.seenOpen(x, y, z, depth) ?? false,
        /** Who a cell's block is down to: 'placed' or 'dug' (the bot), 'built' (someone else), or null. */
        tagOf: (x, y, z) => cells()?.tagOf(x, y, z) ?? null,
        /** The nearest remembered blocks of these names, nearest first: [{x, y, z, name, distance}]. */
        nearestBlocks: (names, from, options = {}) => cells()?.nearest(names, from, options) ?? NONE,
        /** When the bot last looked over a 16-block cube, or 0 for never. */
        lookedAt: (cx, cy, cz) => cells()?.lookedAt(cx, cy, cz) ?? 0,
        /** Whether any cell of a 16-block cube is remembered. */
        hasCells: (cx, cy, cz) => cells()?.hasCells(cx, cy, cz) ?? false,
        /** Calls `visit(x, y, z, name)` for every cell remembered in a 16-block cube, 'air' cells included. */
        eachCell: (cx, cy, cz, visit) => { cells()?.eachCell(cx, cy, cz, visit); },

        // ---- Things ----

        /** What a container held when the bot last looked in, or null when it never did. */
        contentsAt: (x, y, z) => things()?.get(x, y, z)?.contents ?? null,
        /** Things inside a box, by kind or name (`{kinds: ['sign']}`). */
        thingsWithin: (min, max, options = {}) => things()?.within(min, max, options) ?? NONE,
        /** Containers remembered holding an item like this name, nearest first. */
        findItem: (query, from, options = {}) => things()?.findItem(query, from, options) ?? NONE,
        /** Fields of crops remembered near a point, nearest first. */
        fieldsNear: (from, options = {}) => things()?.fieldsNear(from, options) ?? NONE,

        // ---- Seeing ----

        /** Whether memory has taken in all that is in view from where the bot stands. True with nothing open. */
        get viewTakenIn() { return handle[RECORDER]?.viewTakenIn ?? true; },
    };
}
