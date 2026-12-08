// SPDX-License-Identifier: CC0-1.0
// Sight: could a survival player standing here see that block, point, or mob?
//
// This is the geometry under perception. Mineflayer receives every block in every loaded chunk,
// buried ore included, so "what the bot knows" has to be narrowed to "what a straight line from
// its eye can reach". The perception service asks these questions, and so may anything that has to
// check a line of sight itself.
//
// The module is pure: it never touches mineflayer. The caller passes
//   - getStateId(x, y, z): the block state id at a cell, or null/undefined when the client doesn't
//     have that cell (an unloaded chunk). Unknown cells block sight: guessing "air" would let the bot
//     see into chunks it has never received.
//   - stopsSight: a table from buildStopsSightTable(), 1 for state ids that hide what's behind.
// That keeps the hot loop allocation-free (numbers in, numbers out) and lets unit tests run on tiny
// hand-built worlds instead of a server.
import { editionOf } from '../edition/index.js';

// The six face directions of a block, as [x, y, z] unit normals.
const FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

// Where on a face we aim, as fractions across the face's two in-plane axes: the center first (the
// common case, so most checks finish after one ray), then four points near the corners so a face
// that is only partly hidden still counts as seen.
const FACE_SAMPLES = [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]];

// Aim points sit this far outside the face, inside the open neighbour cell, so the ray ends in the
// cell the face is seen *from* and never has to decide which side of a plane it landed on.
const FACE_OFFSET = 1e-3;

// Blocks that stop light (so minecraft-data rates them filterLight 15) but that you can see through.
const SEE_THROUGH_OVERRIDES = new Set(['tinted_glass']);

// Blocks minecraft-data rates as letting light through, but that look like a solid box: a shut shulker
// box is a full cube of shell. Its lid lifts a little when opened, not enough to see past.
const isOpaqueOverride = name => name.endsWith('shulker_box');

// Blocks that stop light in every state but are a full cube in only some. A piston is a full block
// while it is drawn in, and a three-quarter block once it has pushed its head out; like a slab or a
// stair, the smaller shape counts as see-through. On an edition whose states don't say whether a
// piston is out, or with no shapes to read, it stays a wall.
const SHAPE_DECIDES = new Set(['piston', 'sticky_piston']);

// Points on an entity we try to see: just above its feet, its middle, and just below its head.
// Seeing any one of them is enough, the way a player spots a mob's head over a wall.
const ENTITY_SAMPLE_HEIGHTS = [0.1, 0.5, 0.9];

// Then the four upright edges of its box, at its middle and near its head, for a mob half out from
// behind a corner: its middle is hidden but its side is plain to see. Set a little in from the edge,
// so a mob pressed against a wall isn't looked for inside the wall.
const ENTITY_EDGE_HEIGHTS = [0.5, 0.9];
const ENTITY_EDGE_INSET = 0.9;
const ENTITY_EDGES = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

// A dropped item's box is a quarter of a block tall, but the game draws the item over it, bobbing up to a
// fifth of a block above the ground, about half a block tall in all. Sight looks for what is drawn: a fresh
// drop the server reports a little sunk into the block under it is still plain to see on top of it.
const ITEM_DRAWN_HEIGHT = 0.5;

// A collision shape that fills its whole cell.
const isFullCube = shape => Array.isArray(shape) && shape.length === 1 && shape[0].join(',') === '0,0,0,1,1,1';

/**
 * Builds the table of block states that hide what's behind them: full, opaque cubes. How the table is
 * kept depends on how the game numbers block states (src/agent/edition/); it is read with `get(stateId)`.
 *
 * minecraft-data's `transparent` flag can't be used alone for this: it marks chests, slabs, stairs,
 * fences and farmland as non-transparent although you can plainly see past them. Two rules together
 * get it right:
 *   1. A block with a full `block` bounding box that stops all light (`filterLight === 15`) is an
 *      opaque cube in every state: stone, ores, logs, furnaces.
 *   2. A non-transparent block counts in just the states whose collision shape fills the cell. In
 *      practice that is the double slab: a single slab lets you see over it, two stacked are a wall.
 * Other non-full shapes (single slabs, stairs, fences) count as see-through. That is slightly generous,
 * since a bottom slab does hide the lower half of what's behind it, and can be tightened later.
 * Two kinds of block are set by name on top of that: shulker boxes are walls, and a piston follows its
 * shape (a wall when drawn in, see-through when pushed out).
 *
 * @param {object} registry - minecraft-data or bot.registry
 * @returns {{get:(stateId:number) => number}} 1 for a state that blocks sight, else 0
 */
export function buildStopsSightTable(registry) {
    const edition = editionOf(registry);
    const table = edition.stateTable(registry);
    const shapes = registry.blockCollisionShapes;
    for (const block of registry.blocksArray) {
        if (SEE_THROUGH_OVERRIDES.has(block.name)) continue;
        if (isOpaqueOverride(block.name) || (block.boundingBox === 'block' && block.filterLight === 15
            && !(SHAPE_DECIDES.has(block.name) && shapes?.blocks[block.name] !== undefined))) {
            table.setBlock(block, 1);
        } else if ((!block.transparent || SHAPE_DECIDES.has(block.name)) && shapes) {
            const perState = shapes.blocks[block.name];
            const shapeOf = offset => shapes.shapes[Array.isArray(perState) ? perState[offset] : perState];
            edition.stateIdsOf(block).forEach((stateId, offset) => {
                if (isFullCube(shapeOf(offset))) table.set(stateId, 1);
            });
        }
    }
    return table;
}

/**
 * The direction a bot is looking, using mineflayer's convention (yaw 0 faces north, -z; positive pitch
 * looks up). Same formula as mineflayer's ray_trace plugin.
 */
export function viewDirection(yaw, pitch) {
    const cosPitch = Math.cos(pitch);
    return { x: -Math.sin(yaw) * cosPitch, y: Math.sin(pitch), z: -Math.cos(yaw) * cosPitch };
}

// The screen the view is shaped like. The game's field-of-view number is the screen's height in degrees,
// and the width follows from the window's shape; 16:9 is the common one.
const SCREEN_ASPECT = 16 / 9;

/**
 * The view a player has when facing this way: a flat screen `fovDegrees` tall (the game's own FOV number,
 * which on both editions is the vertical angle) and 16:9 wide, so Java's default 70 is about 102 degrees
 * across. A point is on screen when, seen along the facing, it is ahead of the eye and within half the
 * height up or down and half the width to either side. That is a screen's projection, not a cone: a
 * cone as wide as the screen would show things above and below that a player can't see, and one as tall
 * would hide things at the sides that a player can.
 *
 * Worked out once per facing, so a check is a few multiplications. Yaw and pitch follow mineflayer: yaw 0
 * faces north (-z), positive pitch looks up, and the screen is never rolled.
 *
 * @returns {{ahead:object, right:object, up:object, tanHalfWidth:number, tanHalfHeight:number, yaw:number,
 *   pitch:number, widthDegrees:number, heightDegrees:number}|null} null for 360, which means all around
 */
export function screenOf(yaw, pitch, fovDegrees) {
    if (!(fovDegrees < 360)) return null;
    const tanHalfHeight = Math.tan((fovDegrees / 2) * Math.PI / 180);
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    return {
        ahead: { x: -sy * cp, y: sp, z: -cy * cp },
        right: { x: cy, y: 0, z: -sy },
        up: { x: sy * sp, y: cp, z: cy * sp },
        tanHalfWidth: tanHalfHeight * SCREEN_ASPECT,
        tanHalfHeight,
        yaw, pitch,
        widthDegrees: screenWidthDegrees(fovDegrees),
        heightDegrees: fovDegrees,
    };
}

/** How wide the screen of this FOV is, in degrees: 70 tall is about 102 across. 360 stays 360. */
export function screenWidthDegrees(fovDegrees) {
    if (!(fovDegrees < 360)) return 360;
    return 2 * Math.atan(Math.tan((fovDegrees / 2) * Math.PI / 180) * SCREEN_ASPECT) * 180 / Math.PI;
}

/** Is the offset (dx, dy, dz) from the eye on this screen? The eye's own spot counts as on it. */
function onScreen(screen, dx, dy, dz) {
    const { ahead: f, right: r, up: u } = screen;
    const along = dx * f.x + dy * f.y + dz * f.z;
    if (along <= 0) return dx === 0 && dy === 0 && dz === 0;
    const side = dx * r.x + dz * r.z;
    if (side > screen.tanHalfWidth * along || -side > screen.tanHalfWidth * along) return false;
    const high = dx * u.x + dy * u.y + dz * u.z;
    return high <= screen.tanHalfHeight * along && -high <= screen.tanHalfHeight * along;
}

/**
 * Is the point on screen? Takes the same options as the sight checks: `screen` from screenOf, or
 * `fovDegrees` with `viewDir` (a direction from viewDirection). No screen, or 360, means all around.
 */
export function inView(eye, point, opts) {
    const screen = screenFrom(opts);
    return !screen || onScreen(screen, point.x - eye.x, point.y - eye.y, point.z - eye.z);
}

/**
 * How much of a box is on screen: 'none', 'part' or 'all'. 'none' only when it certainly is not: every
 * corner beyond the same edge of the screen. A box that straddles a corner of the view may be called
 * 'part' with nothing of it showing, which costs the caller a look and no more. A caller that looks through
 * the world a 16-block cube at a time asks this of a cube before looking at any of its blocks.
 */
export function boxInView(eye, minX, minY, minZ, maxX, maxY, maxZ, opts) {
    const screen = screenFrom(opts);
    if (!screen) return 'all';
    const { ahead: f, right: r, up: u, tanHalfWidth: w, tanHalfHeight: h } = screen;
    // Outside past each edge counts per corner; a box is out of view when all eight are past one edge.
    let behind = 0, left = 0, rightOut = 0, below = 0, above = 0, inside = 0;
    for (let i = 0; i < 8; i++) {
        const dx = (i & 1 ? maxX : minX) - eye.x, dy = (i & 2 ? maxY : minY) - eye.y, dz = (i & 4 ? maxZ : minZ) - eye.z;
        const along = dx * f.x + dy * f.y + dz * f.z;
        const side = dx * r.x + dz * r.z;
        const high = dx * u.x + dy * u.y + dz * u.z;
        let out = false;
        if (along <= 0) { behind++; out = true; }
        if (side > w * along) { rightOut++; out = true; }
        if (-side > w * along) { left++; out = true; }
        if (high > h * along) { above++; out = true; }
        if (-high > h * along) { below++; out = true; }
        if (!out) inside++;
    }
    if (behind === 8 || left === 8 || rightOut === 8 || above === 8 || below === 8) return 'none';
    return inside === 8 ? 'all' : 'part';
}

// The screen in a set of options: given whole, or made from the older `fovDegrees` and `viewDir`.
function screenFrom(opts) {
    if (opts?.screen !== undefined) return opts.screen;
    const fov = opts?.fovDegrees ?? 360;
    if (!(fov < 360) || !opts?.viewDir) return null;
    const v = opts.viewDir;
    const length = Math.hypot(v.x, v.y, v.z) || 1;
    return screenOf(Math.atan2(-v.x, -v.z), Math.asin(Math.max(-1, Math.min(1, v.y / length))), fov);
}

/**
 * Creates the sight checks over one world.
 * @param {object} options
 * @param {(x:number, y:number, z:number) => number|null|undefined} options.getStateId
 * @param {{get:(stateId:number) => number}} options.stopsSight - from buildStopsSightTable
 */
export function createSight({ getStateId, stopsSight }) {
    if (typeof getStateId !== 'function') throw new Error('createSight needs getStateId(x, y, z)');
    if (typeof stopsSight?.get !== 'function') throw new Error('createSight needs a stopsSight table');

    /** True when the cell hides what's behind it, including cells the client doesn't have. */
    function blocksSight(x, y, z) {
        const id = getStateId(x, y, z);
        if (id === null || id === undefined) return true;
        return stopsSight.get(id) === 1;
    }

    /**
     * Walks the cells a straight segment passes through, from the cell holding `a` to the cell holding
     * `b` (3-D DDA, Amanatides and Woo). The start cell is never checked: it's where the eye is, and a
     * bot with its head in water or tall grass can still see. The end cell is checked.
     *
     * Each axis takes exactly as many steps as the cells between start and end, so the walk always ends
     * on b's cell even when floating point rounds a crossing the wrong way. When a line crosses exactly
     * through an edge or corner, it grazes the cells on either side of it: it is blocked only when the
     * seam is closed (both cells beside an edge are walls), so two solid blocks touching at an edge stay
     * a wall, and a single block's edge doesn't hide what lies past it. Which axis came first used to
     * decide it, so the same line was seen or not by which way it ran.
     */
    function segmentClear(ax, ay, az, bx, by, bz) {
        let x = Math.floor(ax), y = Math.floor(ay), z = Math.floor(az);
        const ex = Math.floor(bx), ey = Math.floor(by), ez = Math.floor(bz);
        const dx = bx - ax, dy = by - ay, dz = bz - az;
        const sx = Math.sign(ex - x), sy = Math.sign(ey - y), sz = Math.sign(ez - z);
        let rx = Math.abs(ex - x), ry = Math.abs(ey - y), rz = Math.abs(ez - z);

        // tMax*: how far along the segment (0..1) until the next crossing on that axis.
        // tDelta*: how far along the segment one whole cell is on that axis.
        const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
        const tDeltaY = dy !== 0 ? Math.abs(1 / dy) : Infinity;
        const tDeltaZ = dz !== 0 ? Math.abs(1 / dz) : Infinity;
        let tMaxX = dx > 0 ? (x + 1 - ax) / dx : dx < 0 ? (x - ax) / dx : Infinity;
        let tMaxY = dy > 0 ? (y + 1 - ay) / dy : dy < 0 ? (y - ay) / dy : Infinity;
        let tMaxZ = dz > 0 ? (z + 1 - az) / dz : dz < 0 ? (z - az) / dz : Infinity;

        while (rx + ry + rz > 0) {
            // An axis with no steps left can't be chosen, whatever rounding says.
            const mx = rx > 0 ? tMaxX : Infinity;
            const my = ry > 0 ? tMaxY : Infinity;
            const mz = rz > 0 ? tMaxZ : Infinity;
            const tx = mx <= my && mx <= mz, ty = my <= mx && my <= mz, tz = mz <= mx && mz <= my;
            if (tx + ty + tz > 1) {
                // Exactly through an edge or a corner: step every tied axis at once, if the seam is open.
                if (!seamOpen(x, y, z, tx ? sx : 0, ty ? sy : 0, tz ? sz : 0)) return false;
                if (tx) { x += sx; tMaxX += tDeltaX; rx--; }
                if (ty) { y += sy; tMaxY += tDeltaY; ry--; }
                if (tz) { z += sz; tMaxZ += tDeltaZ; rz--; }
                if (blocksSight(x, y, z)) return false;
                continue;
            }
            if (tx) { x += sx; tMaxX += tDeltaX; rx--; }
            else if (my <= mz) { y += sy; tMaxY += tDeltaY; ry--; }
            else { z += sz; tMaxZ += tDeltaZ; rz--; }
            if (blocksSight(x, y, z)) return false;
        }
        return true;
    }

    /**
     * Is there a way through the seam a line crosses exactly, from the cell at (x, y, z) to the one
     * across an edge (two of ox, oy, oz set) or a corner (all three)? Across an edge, either cell beside
     * it will do. Across a corner, a cell one step away and then one a second step away must both be open.
     */
    function seamOpen(x, y, z, ox, oy, oz) {
        const steps = [];
        if (ox) steps.push([ox, 0, 0]);
        if (oy) steps.push([0, oy, 0]);
        if (oz) steps.push([0, 0, oz]);
        for (const a of steps) {
            if (blocksSight(x + a[0], y + a[1], z + a[2])) continue;
            if (steps.length === 2) return true;
            for (const b of steps)
                if (b !== a && !blocksSight(x + a[0] + b[0], y + a[1] + b[1], z + a[2] + b[2])) return true;
        }
        return false;
    }

    /**
     * Distance and field-of-view limits. Returns false when the point is out of range or off the screen
     * (screenOf). The screen comes before the ray, so a narrower view costs less, not more: a point out
     * of view never gets one.
     */
    function withinView(eye, px, py, pz, opts) {
        const dx = px - eye.x, dy = py - eye.y, dz = pz - eye.z;
        const maxDistance = opts?.maxDistance ?? Infinity;
        if (dx * dx + dy * dy + dz * dz > maxDistance * maxDistance) return false;
        const screen = screenFrom(opts);
        return !screen || onScreen(screen, dx, dy, dz);
    }

    /**
     * Can a straight line from the eye reach this point? Checks every cell after the eye's, up to and
     * including the point's own cell.
     */
    function canSeePoint(eye, point, opts) {
        if (!withinView(eye, point.x, point.y, point.z, opts)) return false;
        return segmentClear(eye.x, eye.y, eye.z, point.x, point.y, point.z);
    }

    /** Does this block touch at least one cell you could see it from? The cheap first filter. */
    function hasOpenFace(x, y, z) {
        for (const [nx, ny, nz] of FACES)
            if (!blocksSight(x + nx, y + ny, z + nz)) return true;
        return false;
    }

    /**
     * Is any face of the block at (x, y, z) visible from the eye?
     *
     * A face counts when (1) it points toward the eye, (2) the cell in front of it lets sight through,
     * and (3) a straight line from the eye reaches a point just in front of it without crossing
     * anything that blocks sight. Interior blocks fail (2) for every face, so they cost six table
     * lookups and no rays.
     *
     * `opts.face` (a unit normal like [0, 1, 0]) asks about that one face only: placing a block means
     * clicking a particular side, so the reach guard needs to know that side is in view.
     *
     * @returns {{face:number[], point:{x:number,y:number,z:number}}|null} the face and aim point that
     *   were seen, or null when no face is visible.
     */
    function canSeeBlock(eye, x, y, z, opts) {
        if (!withinView(eye, x + 0.5, y + 0.5, z + 0.5, { maxDistance: opts?.maxDistance })) return null;
        const origin = [x, y, z];
        const eyeArr = [eye.x, eye.y, eye.z];
        const only = opts?.face;
        for (const face of FACES) {
            if (only && (face[0] !== only[0] || face[1] !== only[1] || face[2] !== only[2])) continue;
            const axis = face[0] !== 0 ? 0 : face[1] !== 0 ? 1 : 2;
            const sign = face[axis];
            const plane = origin[axis] + (sign > 0 ? 1 : 0);
            // (1) Back faces: the eye must be on the outside of the face's plane.
            if ((eyeArr[axis] - plane) * sign <= 0) continue;
            // (2) A face pressed against an opaque block can't be seen from anywhere.
            if (blocksSight(x + face[0], y + face[1], z + face[2])) continue;
            // (3) Aim at sample points just outside the face.
            const u = (axis + 1) % 3, v = (axis + 2) % 3;
            for (const [su, sv] of FACE_SAMPLES) {
                const p = [0, 0, 0];
                p[axis] = plane + sign * FACE_OFFSET;
                p[u] = origin[u] + su;
                p[v] = origin[v] + sv;
                const point = { x: p[0], y: p[1], z: p[2] };
                if (canSeePoint(eye, point, opts)) return { face: [...face], point };
            }
        }
        return null;
    }

    /**
     * Can the eye see any of an entity's sample points (feet, middle, head, then the edges of its box)?
     * @param {{position:{x:number,y:number,z:number}, height:number, width?:number}} entity - position is at the feet
     */
    function canSeeEntity(eye, entity, opts) {
        const height = entity.name === 'item' ? Math.max(entity.height ?? 0, ITEM_DRAWN_HEIGHT) : entity.height ?? 1.8;
        const { x, y, z } = entity.position;
        for (const fraction of ENTITY_SAMPLE_HEIGHTS) {
            if (canSeePoint(eye, { x, y: y + height * fraction, z }, opts)) return true;
        }
        const half = ((entity.width ?? 0.6) / 2) * ENTITY_EDGE_INSET;
        for (const fraction of ENTITY_EDGE_HEIGHTS) {
            for (const [ex, ez] of ENTITY_EDGES) {
                if (canSeePoint(eye, { x: x + ex * half, y: y + height * fraction, z: z + ez * half }, opts)) return true;
            }
        }
        return false;
    }

    return { blocksSight, hasOpenFace, canSeePoint, canSeeBlock, canSeeEntity };
}
