// The store: one world's memory, with its five layers opened together and saved together.
//
//   cells    every block the bot has seen                              (cells.js)
//   things   chests and their contents, doors, beds, fields, herds     (things.js)
//   trail    where it has walked, as a graph it can route over         (trail.js)
//   places   sites it found, and spots it was given a name for         (places.js)
//   changes  notes for when a place is not as it remembers it          (changes.js)
//
// Each server, world and dimension has its own folder, so the Nether never mixes with the overworld
// and one server's base is never looked for on another. Nothing in here touches the game: the recorder
// writes to the store and the commands read from it.
import path from 'node:path';
import { createCells, fileStorage } from './cells.js';
import { loadChanges } from './changes.js';
import { scopeDir } from '../scope/files.js';
import { loadPlaces } from './places.js';
import { loadThings } from './things.js';
import { loadTrail } from './trail.js';

// Layers written whole take longer as they grow: the trail, by far the largest, takes 3 to 14 ms at 40 km walked
// and 50 to 160 at 400, depending on the computer. Each such save and each layer's opening is timed, and one slow
// enough to be felt is told once a run for each world, so a world that has outgrown a whole-file save says so
// (docs/world-memory.md, Known Limits).
const SLOW_SAVE_MS = 20;
const SLOW_OPEN_MS = 100;
// What has been told, per scope folder, for as long as the process runs: a world opened again (a trip through a
// portal and back) has nothing new to tell.
const toldIn = new Map();
const NAMES = { cells: 'cells', places: 'places', changes: 'change notes', things: 'things', trail: 'trail' };

/**
 * Opens (or starts) the memory for one scope.
 * @param {object} options
 * @param {string} options.baseDir - the folder holding every scope's memory
 * @param {string} options.scope - which world and dimension, from `scopeOf` in scope/scope.js
 * @param {() => number} [options.now]
 * @param {(a, b) => boolean} [options.canWalkStraight] - the trail's question; see trail.js
 * @param {() => number} [options.clock] - milliseconds, for timing the saves
 * @param {number} [options.slowMs] - a layer's save that takes longer is told, once a run for each world
 * @param {(message: string) => void} [options.warn] - where that is told
 */
export function openMemory({ baseDir, scope, now = Date.now, canWalkStraight = undefined, clock = () => performance.now(),
    slowMs = SLOW_SAVE_MS, warn = console.warn } = {}) {
    const dir = scopeDir(baseDir, scope);
    const timings = { opened: {}, saved: {} };
    const told = toldIn.get(dir) ?? toldIn.set(dir, new Set()).get(dir);
    const tell = (key, message) => {
        if (told.has(key)) return;
        told.add(key);
        warn(`[world memory] ${message} See Known Limits in docs/world-memory.md.`);
    };
    const opening = (layer, open) => {
        const start = clock();
        const opened = open();
        const ms = timings.opened[layer] = clock() - start;
        if (ms > SLOW_OPEN_MS) tell(`open ${layer}`, `Opening the ${NAMES[layer]} took ${Math.round(ms)} ms.`);
        return opened;
    };
    const saving = (layer, store) => {
        const timing = timings.saved[layer] = {};
        store.save(dir, { timing, clock });
        const ms = timing.buildMs + timing.writeMs;
        if (ms > slowMs) tell(`save ${layer}`, `Saving the ${NAMES[layer]} took ${Math.round(ms)} ms (${Math.round(timing.buildMs)} to build ` +
            `the text, ${Math.round(timing.writeMs)} to write ${timing.bytes} bytes), and it is saved whole each minute something in it changes.`);
    };

    const places = opening('places', () => loadPlaces(dir, { scope, now }));
    const changes = opening('changes', () => loadChanges(dir, { now, placeName: id => places.get(id)?.name ?? null }));
    const memory = {
        scope, dir, places, changes,
        cells: opening('cells', () => createCells({ storage: fileStorage(path.join(dir, 'cells')), now })),
        things: opening('things', () => loadThings(dir, { scope, now })),
        trail: opening('trail', () => loadTrail(dir, { scope, now, ...(canWalkStraight ? { canWalkStraight } : {}) })),
        /**
         * How long each layer took to open, and to save the last time it was written (`buildMs`, `writeMs`,
         * `bytes`). The cells are saved a region at a time within a budget, so only their opening is here.
         */
        timings,

        /**
         * Writes whatever changed. Only the layers that changed are written, and the cells stop when
         * `budgetMs` is used up and carry on at the next call, so saving cells never holds the game up.
         * @returns {number} cell regions still waiting to be written
         */
        save({ budgetMs = Infinity } = {}) {
            if (memory.trail.dirty) saving('trail', memory.trail);
            if (memory.things.dirty) saving('things', memory.things);
            if (places.dirty) saving('places', places);
            if (changes.dirty) saving('changes', changes);
            return memory.cells.save({ budgetMs });
        },
    };
    return memory;
}
