// A fast scan of the chunk data the client holds, for perception.js.
//
// mineflayer's own block search builds a full Block object for every cell it looks at. On real terrain
// that made one pass over the 32 blocks around the bot cost about 80 ms. This reads the raw block state
// ids straight from the chunk columns instead (about 10 ms for the same volume) and leaves it to the
// caller to decide, cell by cell, what deserves a closer look.
//
// What comes out of here is raw: cells the bot may have no way of seeing. So nothing that decides what the
// bot does may call it: perception puts every cell through the rules of sight before returning anything,
// and a caller that looks around with the same eyes must keep only the cells perception says are in view.
// The browser view calls it too, to draw the world for the person at the page: nothing it reads comes back to the bot.
import { editionOf } from '../edition/index.js';

// Distance along one axis from a point to a row of 16 cells starting at `low` (0 when the point is
// among them). Cells are measured at their low corner, the way mineflayer's own search measures them.
const axisGap = (p, low) => (p < low ? low - p : p > low + 15 ? p - (low + 15) : 0);

/**
 * The 16x16x16 sections that reach into a sphere around `origin`, nearest first. Nearest first matters:
 * a search can stop as soon as the next section is farther away than what it has already found.
 *
 * @param {{x:number, y:number, z:number}} origin - whole-number block coordinates
 * @param {number} radius - in blocks
 * @param {number} minY - lowest block y of the world
 * @param {number} maxY - highest block y of the world
 * @returns {{cx:number, sy:number, cz:number, minDistSq:number}[]} section coordinates (block >> 4) and
 *   the squared distance from the origin to the section's nearest cell
 */
export function sectionsInRange(origin, radius, minY, maxY) {
    const out = [];
    const r2 = radius * radius;
    const y0 = Math.max(minY, Math.floor(origin.y - radius)), y1 = Math.min(maxY, Math.floor(origin.y + radius));
    for (let cx = Math.floor(origin.x - radius) >> 4; cx <= Math.floor(origin.x + radius) >> 4; cx++) {
        const dx = axisGap(origin.x, cx * 16);
        for (let cz = Math.floor(origin.z - radius) >> 4; cz <= Math.floor(origin.z + radius) >> 4; cz++) {
            const dz = axisGap(origin.z, cz * 16);
            for (let sy = y0 >> 4; sy <= y1 >> 4; sy++) {
                const dy = axisGap(origin.y, sy * 16);
                const minDistSq = dx * dx + dy * dy + dz * dz;
                if (minDistSq <= r2) out.push({ cx, sy, cz, minDistSq });
            }
        }
    }
    return out.sort((a, b) => a.minDistSq - b.minDistSq);
}

/**
 * Calls `visit(x, y, z, stateId)` for every cell of one section whose block state is wanted.
 *
 * @param {object} edition - from editionOf (src/agent/edition/), which knows how a section lists its blocks
 * @param {object} column - a chunk column of the bot's world (or one built the same way in a test)
 * @param {number} cx @param {number} sy @param {number} cz - section coordinates
 * @param {number} minY - lowest block y of the world, where the column's first section starts
 * @param {(stateId:number) => boolean} wanted
 * @param {(x:number, y:number, z:number, stateId:number) => boolean|void} visit - returns true to stop the
 *   scan there, as a search out of time does
 */
export function scanSection(edition, column, cx, sy, cz, minY, wanted, visit) {
    // The shortcut mineflayer's own search relies on: a section whose palette (the short list of block
    // states it contains) holds nothing wanted is skipped without reading its 4096 cells. Most of the sky
    // and much of the ground goes this way.
    const summary = edition.sectionSummary(column, sy, minY);
    if (summary?.states && !summary.states.some(wanted)) return;
    const baseX = cx * 16, baseY = sy * 16, baseZ = cz * 16;
    // One position object for every read of this section, so its 4096 reads allocate nothing. It belongs to
    // this scan alone: `visit` may start another search, which reads with a position of its own.
    const local = { x: 0, y: 0, z: 0 };
    for (let ly = 0; ly < 16; ly++) {
        local.y = baseY + ly;
        for (let lz = 0; lz < 16; lz++) {
            local.z = lz;
            for (let lx = 0; lx < 16; lx++) {
                local.x = lx;
                const stateId = edition.readStateId(column, local);
                // null or undefined: a cell the client doesn't have (only test worlds have holes inside a column).
                if (stateId != null && wanted(stateId) && visit(baseX + lx, local.y, baseZ + lz, stateId) === true) return;
            }
        }
    }
}

/**
 * Remembers a yes/no answer per block state, working each one out the first time it is asked. A search
 * asks "could this state match?" for hundreds of thousands of cells but only a few dozen distinct states.
 * @param {object} registry - the game data the state ids belong to
 * @param {(stateId:number) => boolean} decide
 * @returns {(stateId:number) => boolean}
 */
export function lazyStateTable(registry, decide) {
    const table = editionOf(registry).stateTable(registry); // 0: not asked yet, 1: no, 2: yes
    return stateId => {
        let answer = table.get(stateId);
        if (answer === 0) {
            answer = decide(stateId) ? 2 : 1;
            table.set(stateId, answer); // a number no block state has isn't kept, and is decided afresh
        }
        return answer === 2;
    };
}
