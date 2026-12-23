// Noticing: what a cell the bot saw means for its things, its change notes and whose work a block is.
//
// The recorder reads the game and calls these with what it read: names, positions, and what it worked out about
// the look (whether the bot was watching that cell, whether it had looked there before). Nothing here touches
// the game, so it is tested on the store alone. The calls come in a fixed order the recorder keeps: the place a
// cell is in is looked up before the cell can make or grow one, and a difference is noted after the thing at the
// cell has been updated.
//
// `pass` is the recorder's look-around in progress, or null for a cell seen outside one: what appeared and was
// built during it (as runs of x, y, z), the cells first seen in it (`fresh`, by nearKey), the looks just before it
// (`earlier`), whose first-seen cells still count, the cube being gone over and the feet the look began at.
import { AIR, OWN_BLOCK_TAGS, cubeKey } from './cells.js';
import { isCrop, wasBuilt } from './kinds.js';

const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

/**
 * A whole number for a cell near where a look began (within 64 each way), so the cells first seen in that look can
 * be kept in a map without making a key for each.
 */
export const nearKey = (feet, x, y, z) => (((x - feet.x + 64) & 127) << 14) | (((y - feet.y + 64) & 127) << 7) | ((z - feet.z + 64) & 127);

/**
 * @param {object} memory - the store's layers this works on: `cells`, `things`, `changes`, `places`
 * @param {(name: string) => string|null} kindFor - kinds.js's kindOf, or a cached copy of it
 */
export function createNoticing({ cells, things, changes, places }, kindFor) {
    /** Is the block at this cell the bot's own doing: dug out and still empty, or placed (to take down again or
     *  to stay) and still standing? */
    const isMine = (x, y, z, after) => {
        const tag = cells.tagOf(x, y, z);
        return tag === 'dug' ? after === AIR : OWN_BLOCK_TAGS.has(tag) ? after !== AIR : false;
    };

    /**
     * A cell holds something other than memory had: updates whose block it is and tells the change notes.
     * @param {string|null} before - what memory had (null: never seen)
     * @param {string} after - what the bot sees now
     * @param {number|null} place - the place the cell was in before this look
     * @param {boolean} watched - the bot saw this cell under a minute ago, so the change happened in front of it
     * @param {boolean} lookedBefore - the bot had looked over this cube on an earlier visit
     * @param {object|null} pass - the look-around in progress
     * @param {boolean} placing - the bot is placing a block in this very cell
     */
    function noteDifference(x, y, z, before, after, place, watched, lookedBefore, pass, placing) {
        // A double chest, a bed or a door is one thing in two cells. Once its first cell has been seen
        // gone the thing is gone, and the second cell is not a second loss.
        let was = before;
        if (before && kindFor(before)) {
            if (things.get(x, y, z)?.provenance === 'gone') was = AIR;
            things.seeCell({ x, y, z }, after);
        }
        // A block the bot placed, to take down again or to stay, is its own while it stands. Once it is gone,
        // or someone has put another block in its place, the cell is no longer the bot's doing: a player's
        // plank set where the bot once had scaffolding is theirs, not free for the bot to break.
        if (OWN_BLOCK_TAGS.has(cells.tagOf(x, y, z)) && !placing && was !== after && (after === AIR || wasBuilt(before, after))) {
            cells.untag(x, y, z);
        }
        const mine = isMine(x, y, z, after);
        const what = was === after ? null
            : changes.see({ x, y, z, before: was, after, mine, watched, lookedBefore, place });
        if (pass && (what === 'appeared' || what === 'replaced')) pass.appeared.push(x, y, z);
        // Someone else put this block here. Unlike a note, this is kept whether or not the bot watched it
        // happen, and for any block, dirt included: it is the mark of a player having been by.
        if (!mine && wasBuilt(before, after)) {
            cells.tag(x, y, z, 'built');
            pass?.built.push(x, y, z);
        }
        if (before && isCrop(before) && pass?.cube) pass.cube.crops.add(before);
    }

    // The bot knows a block appeared only where it had seen empty space, which is the row of a new wall
    // that stands on ground it had seen. The rest of the wall is cells it never looked at before. But a
    // block first seen in this same look, or in one just before it, of the same kind, touching one that
    // certainly appeared, is part of the same new thing, so it is counted with it. Without this a new hut reads
    // as nine blocks. The looks just before count because a wall can come into view a piece at a time, its
    // upper rows in one look and the row on the ground in the next.
    // The same goes for knowing who built it: such a block is tagged as built along with the row it
    // stands on. Blocks that appeared make notes as they spread; blocks only known to be built (the bot
    // watched them go up, or they are dirt) are tagged and make none.
    /** At the end of a look-around: spreads what appeared and what was built to the new blocks touching them. */
    function spreadAppeared(pass) {
        if (!(pass.appeared.length || pass.built.length)) return;
        spreadFrom(pass, pass.appeared, true);
        spreadFrom(pass, pass.built, false);
    }

    /** Whether a cell was first seen holding this block in the look or one just before it. It is told once. */
    function takeFresh(pass, x, y, z, name) {
        for (const { fresh, feet } of [pass, ...(pass.earlier ?? [])]) {
            const key = nearKey(feet, x, y, z);
            if (fresh.get(key) === name) return fresh.delete(key);
        }
        return false;
    }

    function spreadFrom(pass, queue, note) {
        while (queue.length) {
            const z = queue.pop(), y = queue.pop(), x = queue.pop();
            const name = cells.read(x, y, z);
            const built = cells.tagOf(x, y, z) === 'built';
            for (const [dx, dy, dz] of SIDES) {
                const nx = x + dx, ny = y + dy, nz = z + dz;
                if (!takeFresh(pass, nx, ny, nz, name)) continue;
                if (note) changes.see({ x: nx, y: ny, z: nz, before: AIR, after: name, mine: isMine(nx, ny, nz, name), place: places.at({ x: nx, y: ny, z: nz })?.id ?? null });
                if (built && cells.tagOf(nx, ny, nz) == null) cells.tag(nx, ny, nz, 'built');
                queue.push(nx, ny, nz);
            }
        }
    }

    /**
     * A cube gone over in a look-around, with the crops seen in it: each crop's field is what memory holds of
     * that crop in the cube, so plants hidden from this angle still count.
     * @param {{cx, cy, cz, crops: Set<string>, ripe: Map<string, number>}} cube
     * @param {{from: number|null, day: number|null}} how - the crumb the look was from, and the game's day
     */
    function noteFields(cube, how) {
        if (!cube.crops.size) return;
        const summary = cells.cubeSummary(cube.cx, cube.cy, cube.cz)?.names;
        for (const crop of cube.crops) {
            const entry = summary?.get(crop);
            things.setField(cube.cx, cube.cy, cube.cz, crop,
                { count: entry?.count ?? 0, ripe: cube.ripe.get(crop) ?? 0, min: entry?.min ?? null, max: entry?.max ?? null }, how);
        }
    }

    return { isMine, noteDifference, spreadAppeared, noteFields };
}

/**
 * Herd animals seen in a look, grouped per cube: for each cube, one herd per kind of animal, at the middle of them
 * (rounded down, so it stays inside their cube).
 * @param {Iterable<{name: string, position: {x, y, z}}>} animals - the herd animals in view
 * @returns {Map<string, {cx, cy, cz, herds: {kind, count, x, y, z}[]}>} by the cube's cubeKey, as the recorder looks them up
 */
export function herdsIn(animals) {
    const groups = new Map();
    for (const { name, position: p } of animals) {
        const cx = Math.floor(p.x) >> 4, cy = Math.floor(p.y) >> 4, cz = Math.floor(p.z) >> 4;
        const key = cubeKey(cx, cy, cz);
        const group = groups.get(key) ?? groups.set(key, { cx, cy, cz, kinds: new Map() }).get(key);
        const herd = group.kinds.get(name) ?? group.kinds.set(name, { kind: name, count: 0, x: 0, y: 0, z: 0 }).get(name);
        herd.count++; herd.x += p.x; herd.y += p.y; herd.z += p.z;
    }
    const herds = new Map();
    for (const [key, { cx, cy, cz, kinds }] of groups) {
        herds.set(key, { cx, cy, cz, herds: [...kinds.values()].map(h => ({ kind: h.kind, count: h.count,
            x: Math.floor(h.x / h.count), y: Math.floor(h.y / h.count), z: Math.floor(h.z / h.count) })) });
    }
    return herds;
}
