// The recorder: watches what the bot sees and does, and writes it into the memory store.
//
// It is the only part of world memory that touches the game. It never calls a model and never decides
// what the bot does. What a seen cell means once it has been read (a difference worth a note, whose work a block
// is, a field, a herd) is worked out in noticing.js, which the recorder calls in order. Its jobs:
//   1. Look around. For every cube within reach, test each block that could be seen for a line of sight
//      from the bot's eyes, and write the ones in view to the store. Only what is in view is written:
//      memory is what the bot saw, whatever the fair-play setting. Under a narrowed field of view that
//      means what was on screen, with the bot facing the way it faced at that moment.
//   2. Notice differences. A cell that is in view and no longer holds what memory says is corrected,
//      and reported to the change notes.
//   3. Keep things up to date: chests, doors, beds and the rest, the crops per cube, the animals in view.
//   4. Drop trail crumbs as the bot moves.
//   5. Take a snapshot of a container's contents when the bot opens it and again when it closes it, and of
//      a shelf's whenever its front is in view: a shelf's items are on show, not behind a lid.
//   6. Tag what the bot digs and places, so its own work is never reported back to it as a change.
//
// The look-around is spread over many short slices (a few milliseconds each), so it never holds up the
// bot's own movement. Nothing runs while the bot stands still and no block near it changes.
import Vec3 from 'vec3';
import { boxInView, buildStopsSightTable } from '../perception/sight.js';
import { scanSection, sectionsInRange } from '../perception/block_scan.js';
import { editionOf } from '../edition/index.js';
import { propsOfState } from './block_state.js';
import { AIR, OTHER_NAME, cubeKey } from './cells.js';
import { isCrop, isHerdAnimal, isRipe, isShelf, kindOf, moveKindOf, partnerOffset, startsPlace } from './kinds.js';
import { createNoticing, herdsIn, nearKey } from './noticing.js';

const TAU = 2 * Math.PI;
const WATCHING_MS = 60_000; // a cell seen this recently was being watched: a change to it is no surprise
const containerWatch = new WeakMap(); // bot -> the one wrapper around its openBlock

/**
 * @param {object} options
 * @param {object} options.bot - the mineflayer bot
 * @param {object} options.memory - from openMemory (store.js)
 * @param {object} [options.perception] - from createPerception; the recorder uses its eyes. It can be
 *   handed over later with attach(), since perception in turn is given the recorder's `view`
 * @param {() => number} [options.now] - wall clock in ms
 * @param {() => number} [options.clock] - fine-grained clock in ms, for the time budget
 * @param {number} [options.radius] - how far around the bot it looks
 * @param {number} [options.tickBudgetMs] - most time one tick() may spend
 */
export function createRecorder({ bot, memory, perception = null, now = Date.now, clock = () => performance.now(),
    radius = 24, tickBudgetMs = 4 } = {}) {
    const registry = bot.registry;
    const { cells, things, places, trail, changes } = memory;
    let sight = null, readState = null, columnAt = null;
    function attach(eyes) {
        perception = eyes;
        ({ sight, readState, columnAt } = eyes);
    }
    if (perception) attach(perception);
    const edition = editionOf(registry);
    const stopsSight = buildStopsSightTable(registry);
    // What the bot sees with: how far, and the screen it faces right now (none when it sees all around).
    // Asked afresh for every slice of a look-around, so a look spread over slices while the bot turns
    // sees what each slice faced.
    let looking = { maxDistance: radius + 2, screen: null };
    const lookingNow = () => { looking = { maxDistance: radius + 2, screen: perception.screenNow?.() ?? null }; };

    // What the recorder needs to know about each block state, worked out once. Each is a table with a 1
    // for the states that are so (see src/agent/edition/).
    const isAir = edition.stateTable(registry);
    const isSolid = edition.stateTable(registry);   // a full block the bot can't walk through
    const holdsUp = edition.stateTable(registry);   // something to stand on or in: solid, water, a ladder
    for (const block of registry.blocksArray) {
        if (block.name === 'air' || block.name === 'cave_air' || block.name === 'void_air') isAir.setBlock(block, 1);
        if (block.boundingBox === 'block') { isSolid.setBlock(block, 1); holdsUp.setBlock(block, 1); }
        if (moveKindOf(block.name) !== 'walk' && moveKindOf(block.name) !== 'door') holdsUp.setBlock(block, 1);
    }
    const kinds = new Map();   // block name -> kind, so kinds.js is asked once per name
    const kindFor = name => { let kind = kinds.get(name); if (kind === undefined) kinds.set(name, kind = kindOf(name)); return kind; };
    const props = new Map();   // state id -> properties by name
    const propsFor = stateId => { let p = props.get(stateId); if (p === undefined) props.set(stateId, p = propsOfState(registry, stateId)); return p; };
    const noticing = createNoticing(memory, kindFor);

    // Which cells the bot has been watching, so that a difference at a cell it was looking at is not
    // reported as news: it happened in front of it.
    //
    // Each look-around has a number, and each cell keeps the number of the last look that saw it. A look
    // stays the bot's view of the world until the next one begins, because the recorder only looks again
    // when the bot moves or something near it changes: a bot standing still in an unchanged world goes on
    // seeing what its last look saw, however long it stands there. Each tick confirms that the current
    // look is still what the bot sees (the tick is what would have noticed otherwise). So a cell counts
    // as watched while the look that last saw it was confirmed under a minute ago.
    //
    // Before, the time was refreshed only by a new look, and a bot that stood a quiet minute in front of
    // a wall reported the wall gone when it was torn down in front of it. And it was kept per cube, so the
    // cells still in view kept the cube fresh, and a cell seen long ago, out of view since, counted as
    // watched with them.
    //
    // `before` is when the cube was last looked over before this stretch of watching began, so "I had
    // looked here on an earlier visit" stays true however long the bot stays.
    const recent = new Map();     // cube key -> { seen: look number per cell, latest, before }
    const lookEnded = new Map();  // look number -> when it was last confirmed, for looks that ended lately
    let lookNumber = 1;           // the current look
    let confirmed = -Infinity;    // when a tick last found the current look still to be what the bot sees
    const watching = (number, t) => {
        const ended = number === lookNumber ? confirmed : lookEnded.get(number);
        return ended !== undefined && t - ended <= WATCHING_MS;
    };
    function recently(x, y, z, t) {
        const key = cubeKey(x >> 4, y >> 4, z >> 4);
        let entry = recent.get(key);
        if (!entry || !watching(entry.latest, t)) {
            entry = { seen: new Uint32Array(4096), latest: 0, before: cells.lookedAt(x >> 4, y >> 4, z >> 4) };
            recent.set(key, entry);
        }
        const i = ((y & 15) << 8) | ((z & 15) << 4) | (x & 15);
        const last = entry.seen[i];
        entry.seen[i] = entry.latest = lookNumber;
        return { watched: last !== 0 && watching(last, t), lookedBefore: entry.before > 0 };
    }
    /**
     * A new look begins: the one before it stops being what the bot sees now. It was last known to be
     * true at the tick before this one; what changed came after.
     */
    function nextLook(t) {
        if (confirmed > -Infinity) lookEnded.set(lookNumber, confirmed);
        lookNumber++;
        confirmed = t;
    }
    /** Forgets looks, and cubes, that ended too long ago to count as watched. */
    function forgetOldLooks(t) {
        for (const [number, ended] of lookEnded) if (t - ended > WATCHING_MS) lookEnded.delete(number);
        for (const [key, entry] of recent) if (!watching(entry.latest, t)) recent.delete(key);
    }

    let eye = null;                 // where the current look is from
    let feet = { x: 0, y: 0, z: 0 };
    let pass = null;                // the look-around in progress
    let lastPassEye = null;
    let lastPassFacing = null;      // the screen the last look-around began with, under a narrowed view
    let worldChanged = true;        // a block changed nearby since the last look began
    let opened = null;              // the container window the bot has open, and where the container is
    let timer = null;
    let listening = false;

    const eyeOrFeet = () => eye ?? bot.entity.position;

    /** Touch: the cells the body is in, the ones just below and above, and the four beside each. */
    function touching(x, y, z) {
        const sideways = Math.abs(x - feet.x) + Math.abs(z - feet.z);
        const dy = y - feet.y;
        return sideways === 0 ? dy >= -1 && dy <= 2 : sideways === 1 && (dy === 0 || dy === 1);
    }

    /** Is this cell in view? Gives the face it was seen through when there is one, else true, else null. */
    function look(x, y, z, stateId) {
        if (touching(x, y, z)) return true;
        if (!stopsSight.get(stateId) && sight.canSeePoint(eye, { x: x + 0.5, y: y + 0.5, z: z + 0.5 }, looking)) return true;
        return sight.canSeeBlock(eye, x, y, z, looking)?.face ?? null;
    }

    /**
     * What a sign says, its lines joined by " / ", or undefined when it says nothing. The edition seam
     * gives the text of each side with its lines on separate rows, the back side after the front.
     */
    function signText(x, y, z) {
        try {
            // The real bot's blockAt needs a vector: a plain {x, y, z} throws, which this catch once hid.
            const sides = edition.signSidesOf(bot.blockAt(new Vec3(x, y, z)));
            const lines = sides.flatMap(side => String(side ?? '').split('\n')).map(line => line.trim()).filter(Boolean);
            return lines.join(' / ') || undefined;
        } catch { return undefined; }
    }

    /**
     * What is on a shelf, noted when its front is in view. A shelf's items stand on its front, so a
     * player sees them from in front of it, and not from behind it, beside it or above it: from there it
     * is a shelf whose contents are unknown, as a chest is before it is opened. The front is in view when
     * the eye is past the shelf's front face, with the shelf itself in view (which is why this is asked).
     */
    function noteShelf(x, y, z) {
        let shown = null;
        try { shown = edition.shelfOf(bot.blockAt(new Vec3(x, y, z))); } catch { return; }
        if (!shown?.slots || !inFrontOf(x, y, z, shown.facing)) return;
        things.setContents({ x, y, z }, shown.slots.filter(Boolean), { slots: 3, freeSlots: shown.slots.filter(slot => !slot).length });
    }
    function inFrontOf(x, y, z, facing) {
        const from = eyeOrFeet();
        switch (facing) {
            case 'south': return from.z > z + 1;
            case 'north': return from.z < z;
            case 'east': return from.x > x + 1;
            case 'west': return from.x < x;
            default: return false;
        }
    }

    /**
     * Where the other half of a two-block thing is: from its state where the game keeps it there, else
     * from what the edition finds elsewhere (a Bedrock double chest names its partner in its block
     * entity). The block is only built if the edition asks for what it holds.
     */
    function otherHalf(x, y, z, name, state) {
        const offset = partnerOffset(name, state);
        if (offset) return { x: x + offset.x, y: y + offset.y, z: z + offset.z };
        const block = { position: { x, y, z }, get entity() { try { return bot.blockAt(new Vec3(x, y, z))?.entity; } catch { return undefined; } } };
        return edition.otherHalfOf(block);
    }

    // ---- Writing one seen cell ----

    // The cell the bot is placing a block in, while that placement is recorded: the block it replaces
    // (grass, snow, water) is not someone else's change.
    let placingAt = null;
    const placing = (x, y, z) => placingAt !== null && placingAt.x === x && placingAt.y === y && placingAt.z === z;

    /** The bot sees (or touches) this cell holding this block state right now. */
    function record(x, y, z, stateId) {
        const type = registry.blocksByStateId[stateId];
        if (!type) return;
        const name = isAir.get(stateId) ? AIR : type.name;
        const t = now();
        const before = cells.write(x, y, z, name);
        const kind = name === AIR ? null : kindFor(name);
        const differs = before === null ? Boolean(kind) : before !== name && before !== OTHER_NAME;
        // The place is looked up before this thing can make or grow one: "a new thing in a place I knew"
        // has to mean a place that was there already.
        const place = differs ? places.at({ x, y, z })?.id ?? null : null;
        let secondHalf = false;
        if (kind) {
            const state = propsFor(stateId);
            const { thing, isNew } = things.see({ x, y, z }, name, {
                state, from: trail.current, fromDistance: Math.hypot(x + 0.5 - eyeOrFeet().x, y + 0.5 - eyeOrFeet().y, z + 0.5 - eyeOrFeet().z),
                day: bot.time?.day ?? null,
                partner: otherHalf(x, y, z, name, state),
                ...(kind === 'sign' ? { text: signText(x, y, z) } : {}),
            });
            if (isNew && startsPlace(kind)) places.noteThing(thing);
            if (kind === 'container' && isShelf(name)) noteShelf(x, y, z);
            // The other cell of a two-block thing the bot already has: not a second new thing.
            secondHalf = !isNew && thing.also?.x === x && thing.also.y === y && thing.also.z === z && (before === null || before === AIR);
        } else if (pass?.cube && isCrop(name)) {
            pass.cube.crops.add(name);
            if (isRipe(name, propsFor(stateId))) pass.cube.ripe.set(name, (pass.cube.ripe.get(name) ?? 0) + 1);
        }
        // Only cells near where this look began fit the map's numbering; a far one (asked about by a
        // skill mid-look) is left out so that it can never be taken for a near one.
        if (before === null && pass && name !== AIR && Math.abs(x - feet.x) < 64 && Math.abs(y - feet.y) < 64 && Math.abs(z - feet.z) < 64)
            pass.fresh.set(nearKey(feet, x, y, z), name);
        const { watched, lookedBefore } = recently(x, y, z, t);
        if (differs && !secondHalf) noticing.noteDifference(x, y, z, before, name, place, watched, lookedBefore, pass, placing(x, y, z));
    }

    function recordAt(pos) {
        const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
        const stateId = readState(x, y, z);
        if (stateId != null) record(x, y, z, stateId);
    }

    // ---- The look-around ----

    function startPass() {
        const p = bot.entity.position;
        eye = perception.eye();
        feet = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
        const minY = bot.game?.minY ?? -64;
        const maxY = minY + (bot.game?.height ?? 384) - 1;
        pass = { sections: sectionsInRange(feet, radius, minY, maxY), next: 0, queue: [], cube: null, minY,
            crumb: trail.current, fresh: new Map(), appeared: [], built: [], facing: looking.screen, feet };
        lastPassEye = eye;
        lastPassFacing = looking.screen;
        worldChanged = false;
        nextLook(now());
        try {
            const biome = registry.biomes?.[bot.world.getBiome(p)]?.name;
            if (biome) things.recordBiome(p, biome);
        } catch { /* biome data is missing in some test worlds */ }
    }

    /**
     * The bot turned while a look-around is under way. The cubes it already went over showed only what the old
     * screen showed, and a look takes seconds, a few milliseconds at a time: a player who turns to look at
     * something for a second sees it, and without this the bot could turn back before the look-around was
     * done and never record it. So the cubes gone over that the new screen shows are looked at again next,
     * before the rest. The rest are kept, so a bot that turns often still gets round to the far cubes.
     */
    function lookAgain() {
        pass.facing = lastPassFacing = looking.screen;
        // Each cube is in the list once: those looked at again come only from the part already gone over.
        const again = pass.sections.slice(0, pass.next)
            .filter(({ cx, sy, cz }) => boxInView(eye, cx * 16, sy * 16, cz * 16, cx * 16 + 16, sy * 16 + 16, cz * 16 + 16, looking) !== 'none');
        pass.sections = [...again, ...pass.sections.slice(pass.next)];
        pass.next = 0;
    }

    // Gathers the cells of one cube that could be in view: blocks with an open side, and remembered
    // blocks that are now air. Buried blocks are dropped here, before they cost a ray.
    function scanCube(section) {
        const { cx, sy: cy, cz } = section;
        const column = columnAt(cx, cz);
        if (!column) return; // not loaded: nothing can be said about it
        // The cube counts as looked over from here only if all of it is within reach.
        // Under a narrowed view it must also be all on screen; a cube wholly off screen is not looked at at
        // all, unless the bot is touching it. Touch doesn't need the eyes.
        const onScreen = boxInView(eye, cx * 16, cy * 16, cz * 16, cx * 16 + 16, cy * 16 + 16, cz * 16 + 16, looking);
        const touched = feet.x + 1 >= cx * 16 && feet.x - 1 < cx * 16 + 16 && feet.z + 1 >= cz * 16 && feet.z - 1 < cz * 16 + 16
            && feet.y + 2 >= cy * 16 && feet.y - 1 < cy * 16 + 16;
        if (onScreen === 'none' && !touched) return;
        const reach = (lo, at) => Math.max(Math.abs(lo - at), Math.abs(lo + 15 - at));
        const whole = onScreen === 'all' && Math.hypot(reach(cx * 16, feet.x), reach(cy * 16, feet.y), reach(cz * 16, feet.z)) <= radius;
        pass.cube = { cx, cy, cz, whole, crops: new Set(), ripe: new Map() };
        const remembered = cells.hasCells(cx, cy, cz);
        if (edition.sectionSummary(column, cy, pass.minY)?.empty && !remembered) return; // open air, and nothing to check
        const r2 = radius * radius;
        scanSection(edition, column, cx, cy, cz, pass.minY, () => true, (x, y, z, stateId) => {
            if ((x - feet.x) ** 2 + (y - feet.y) ** 2 + (z - feet.z) ** 2 > r2) return;
            if (isAir.get(stateId)) {
                if (!remembered) return;
                const was = cells.read(x, y, z);
                if (was === null || was === AIR) return;
            } else if (stopsSight.get(stateId) && !sight.hasOpenFace(x, y, z) && !touching(x, y, z)) {
                return;
            }
            pass.queue.push(x, y, z, stateId);
        });
    }

    function finishCube(cube) {
        cells.markLooked(cube.cx, cube.cy, cube.cz, cube.whole ? pass.crumb : null);
        noticing.noteFields(cube, { from: pass.crumb, day: bot.time?.day ?? null });
    }

    // Animals in view, per cube. A remembered herd whose spot is in view with no such animal near it has
    // moved on, and is forgotten; one whose spot can't be seen from here is left as it was remembered.
    function finishPass() {
        noticing.spreadAppeared(pass);
        const animals = [];
        for (const entity of perception.entities()) {
            if (isHerdAnimal(entity.name) && entity.position) animals.push(entity);
        }
        const herds = herdsIn(animals);
        const how = { from: pass.crumb, day: bot.time?.day ?? null };
        for (const herd of things.herdsNear(feet, { maxDistance: radius })) {
            const key = cubeKey(herd.x >> 4, herd.y >> 4, herd.z >> 4);
            if (herds.has(key) || !sight.canSeePoint(eye, { x: herd.x + 0.5, y: herd.y + 0.5, z: herd.z + 0.5 }, looking)) continue;
            things.setHerds(herd.x >> 4, herd.y >> 4, herd.z >> 4, [], how);
        }
        for (const { cx, cy, cz, herds: seen } of herds.values()) things.setHerds(cx, cy, cz, seen, how);
        forgetOldLooks(now());
    }

    /**
     * Has the bot turned far enough since a look-around began that it sees much it didn't then? More than
     * a quarter of the screen's width or height. Under a view all around, turning shows nothing new.
     */
    function turnedFrom(before, after) {
        if (!after) return false;
        if (!before) return true;
        const yawTurn = Math.abs(((after.yaw - before.yaw) % TAU + TAU + Math.PI) % TAU - Math.PI);
        const pitchTurn = Math.abs(after.pitch - before.pitch);
        return yawTurn * 180 / Math.PI > after.widthDegrees / 4 || pitchTurn * 180 / Math.PI > after.heightDegrees / 4;
    }

    /**
     * Does the last look-around still show what the bot sees? Yes while it stands where that look began, faces
     * about the same way, and nothing near it has changed since. Reads the screen afresh.
     */
    function lastLookStands() {
        lookingNow();
        const e = perception.eye();
        const moved = !lastPassEye || Math.hypot(e.x - lastPassEye.x, e.y - lastPassEye.y, e.z - lastPassEye.z) >= 1;
        return !moved && !worldChanged && !turnedFrom(lastPassFacing, looking.screen);
    }

    /** One slice of work. Call it often; it returns as soon as its time is used up or nothing is left to do. */
    function tick({ budgetMs = tickBudgetMs } = {}) {
        if (!bot.entity?.position) return;
        changes.settle();
        const p = bot.entity.position;
        lookingNow();
        if (!pass) {
            // Standing still in an unchanged world, facing the same way: still seeing the same.
            if (lastLookStands()) { confirmed = now(); return; }
            startPass();
        } else if (Math.abs(Math.floor(p.x) - feet.x) + Math.abs(Math.floor(p.y) - feet.y) + Math.abs(Math.floor(p.z) - feet.z) > 16) {
            startPass(); // the bot has left the area this look was covering
        } else {
            if (turnedFrom(pass.facing, looking.screen)) lookAgain();
            confirmed = now();
        }
        const deadline = clock() + budgetMs;
        do {
            if (pass.queue.length) {
                const stateId = pass.queue.pop(), z = pass.queue.pop(), y = pass.queue.pop(), x = pass.queue.pop();
                const seen = look(x, y, z, stateId);
                if (!seen) continue;
                record(x, y, z, stateId);
                if (seen !== true) {
                    // The cell in front of the face it saw: the bot looked straight through it. Seeing the top
                    // of a block, it looked down through the air over it from as high as its eye (as the look
                    // was tested); seeing the underside, up through the air under it from as low as its eye;
                    // seeing a side, only across, as along a tunnel.
                    const fx = x + seen[0], fy = y + seen[1], fz = z + seen[2];
                    const front = readState(fx, fy, fz);
                    if (front != null && isAir.get(front)) cells.sawEmpty(fx, fy, fz, seen[1] !== 0 ? Math.floor(eye.y) : null);
                }
            } else if (pass.cube) {
                finishCube(pass.cube);
                pass.cube = null;
            } else if (pass.next < pass.sections.length) {
                scanCube(pass.sections[pass.next++]);
            } else {
                finishPass();
                pass = null;
                break;
            }
        } while (clock() < deadline);
    }

    // ---- The trail ----

    // The cell the feet were last in, to know when the bot has moved into another.
    let bodyAt = null;

    function onMove() {
        const p = bot.entity?.position;
        if (!p) return;
        // Touch: the bot knows what its body is in and what it stands on, eyes or not. A look-around takes a
        // while, so a bot on the move would pass through cells between two of them, up a column of vines say,
        // and keep nothing of them; each cell the body enters is recorded as it enters it.
        const fx = Math.floor(p.x), fy = Math.floor(p.y), fz = Math.floor(p.z);
        if (bodyAt?.x !== fx || bodyAt.y !== fy || bodyAt.z !== fz) {
            bodyAt = { x: fx, y: fy, z: fz };
            for (let dy = -1; dy <= 1; dy++) {
                const stateId = readState(fx, fy + dy, fz);
                if (stateId == null) continue;
                record(fx, fy + dy, fz, stateId);
                // Open air is kept only where the bot knows it to be open, as for the air it looks through.
                if (isAir.get(stateId)) cells.sawEmpty(fx, fy + dy, fz);
            }
        }
        const under = readState(Math.floor(p.x), Math.floor(p.y + 0.01), Math.floor(p.z));
        const kind = under == null ? 'walk' : moveKindOf(registry.blocksByStateId[under]?.name);
        const supported = Boolean(bot.entity.onGround) || Boolean(bot.entity.isInWater) || kind === 'ladder' || kind === 'water';
        trail.visit(p, { kind, supported });
    }

    /**
     * Could the bot walk in a straight line between two spots? Every half block along the line there
     * has to be room for its body and something under its feet, allowing a step up or down of one block.
     * A wall, a pane of glass or a gap in the floor all say no. The trail asks this before treating two
     * nearby crumbs as the same spot.
     */
    function canWalkStraight(a, b) {
        const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) * 2));
        for (let i = 0; i <= steps; i++) {
            const f = i / steps;
            const x = Math.floor(a.x + (b.x - a.x) * f), z = Math.floor(a.z + (b.z - a.z) * f);
            const y = Math.floor(a.y + (b.y - a.y) * f + 0.2);
            let room = false;
            for (const level of [y, y + 1, y - 1]) {
                const feetCell = readState(x, level, z), head = readState(x, level + 1, z), ground = readState(x, level - 1, z);
                if (feetCell == null || head == null || ground == null) return false; // not loaded: can't tell
                if (!isSolid.get(feetCell) && !isSolid.get(head) && (holdsUp.get(ground) || holdsUp.get(feetCell))) { room = true; break; }
            }
            if (!room) return false;
        }
        return true;
    }

    // ---- Containers, and the bot's own digging and placing ----

    function snapshot() {
        if (!opened) return;
        const window = opened.window;
        const items = window.containerItems().map(item => ({ name: item.name, count: item.count }));
        const slots = Number.isInteger(window.inventoryStart) ? window.inventoryStart : null;
        recordAt(opened.pos); // the bot has its hands on it: make sure memory has the container itself
        things.setContents(opened.pos, items, { slots, freeSlots: slots === null ? null : slots - window.containerItems().length });
    }

    // Every way of opening a container block goes through bot.openBlock, so one wrapper sees them all.
    // The bot is wrapped once, however many recorders come and go (one per dimension the bot visits);
    // the wrapper passes each opening on to whichever recorder is listening now.
    function watchContainers() {
        let watch = containerWatch.get(bot);
        if (!watch) {
            if (typeof bot.openBlock !== 'function') return;
            watch = { onOpen: null };
            containerWatch.set(bot, watch);
            const openBlock = bot.openBlock;
            bot.openBlock = async function (block, ...rest) {
                const window = await openBlock.call(this, block, ...rest);
                try { watch.onOpen?.(block, window); }
                catch (error) { console.warn('[world memory] Could not note what is in the container:', error.message); }
                return window;
            };
        }
        watch.onOpen = onOpen;
    }
    const onOpen = (block, window) => {
        if (!block?.position || typeof window?.containerItems !== 'function') return;
        opened = { window, pos: block.position };
        snapshot();
    };
    const onWindowClose = window => {
        if (opened?.window !== window) return;
        try { snapshot(); } catch { /* the window is gone; the look taken when it opened stands */ }
        opened = null;
    };
    const onDug = block => { if (block?.position) { cells.tag(block.position.x, block.position.y, block.position.z, 'dug'); recordAt(block.position); } };
    const onPlaced = (oldBlock, newBlock) => {
        const pos = newBlock?.position ?? oldBlock?.position;
        if (!pos) return;
        cells.tag(pos.x, pos.y, pos.z, 'placed');
        placingAt = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
        try { recordAt(pos); } finally { placingAt = null; }
    };
    const onBlockUpdate = (oldBlock, newBlock) => {
        const pos = (newBlock ?? oldBlock)?.position;
        const p = bot.entity?.position;
        if (pos && p && Math.abs(pos.x - p.x) <= radius && Math.abs(pos.y - p.y) <= radius && Math.abs(pos.z - p.z) <= radius) worldChanged = true;
    };
    // What stands on a shelf changes without the block changing: the game sends the shelf's block entity
    // again. That is something new to look at, as a changed block is.
    const onBlockEntityData = block => { if (isShelf(block?.name)) onBlockUpdate(null, block); };
    // A chunk arriving is new world to look at. Without this, a bot that lands somewhere (a spawn, a
    // teleport) before its chunks have loaded would look once at nothing and, standing still, never again.
    const onChunkLoad = corner => {
        const p = bot.entity?.position;
        if (!corner || !p || (Math.abs(corner.x + 8 - p.x) <= radius + 8 && Math.abs(corner.z + 8 - p.z) <= radius + 8)) worldChanged = true;
    };
    // A death breaks the trail: the bot comes back somewhere else. It also costs the recorder its ear for
    // digging. mineflayer's digging plugin removes every 'diggingCompleted' listener when the bot dies, this
    // one included, and without it the cells the bot digs afterwards are not marked as its own doing, so they
    // can come back as "this place changed". The listener is put back once the death has been dealt with, in a
    // microtask, so it lands after mineflayer's removal whichever of the two heard of the death first.
    const listenForDigs = () => { bot.off?.('diggingCompleted', onDug); if (listening) bot.on?.('diggingCompleted', onDug); };
    const onDeath = () => { trail.breakStretch(); queueMicrotask(listenForDigs); };
    const listeners = [['move', onMove], ['windowClose', onWindowClose], ['diggingCompleted', onDug], ['blockPlaced', onPlaced],
        ['blockUpdate', onBlockUpdate], ['blockEntityData', onBlockEntityData], ['chunkColumnLoad', onChunkLoad], ['death', onDeath]];

    // ---- What perception is told the bot remembers ----
    //
    // Perception answers "what is there?" for cells out of sight from memory. This is world memory in
    // the shape perception expects of a memory (its `memory` option).
    const view = {
        scope: memory.scope,
        observeBlock(pos, name, provenance, stateId) {
            if (Number.isInteger(stateId)) record(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z), stateId);
            else recordAt(pos);
        },
        observeCell(pos) { recordAt(pos); },
        /** What the bot believes is at a cell, or null: a thing with its state, or a plain block by name. */
        get(x, y, z) {
            const thing = things.get(x, y, z);
            if (thing && thing.provenance !== 'gone') {
                const main = thing.x === x && thing.y === y && thing.z === z;
                return { x, y, z, name: thing.name, state: (main ? thing.state : thing.alsoState) ?? null, lastSeen: thing.lastSeen, provenance: 'observed' };
            }
            const name = cells.read(x, y, z);
            if (!name || name === AIR || name === OTHER_NAME) return null;
            return { x, y, z, name, lastSeen: cells.lookedAt(x >> 4, y >> 4, z >> 4), provenance: 'observed' };
        },
        /** The nearest remembered blocks that could match: by name, or by a test on the name. */
        recall({ names = null, accepts = null, point, maxDistance, count }) {
            const wanted = names ?? [...cells.namesWithin(point, maxDistance)].filter(name => name !== OTHER_NAME && accepts(name));
            if (!wanted.length) return [];
            return cells.nearest(wanted, point, { maxDistance, limit: count })
                .map(hit => view.get(hit.x, hit.y, hit.z)).filter(Boolean);
        },
        /**
         * Does the bot remember open space at a cell: seen empty, or over empty space it looked down on?
         * Route planning asks this, to tell a drop it has seen from ground it has not (see cells.seenOpen).
         * It reaches down as far as a look-around reaches, since nothing farther down was ever recorded
         * from above.
         */
        sawOpen: (x, y, z) => cells.seenOpen(x, y, z, radius),
        /**
         * Is this a block whose default state would say something the bot doesn't know, when memory holds its
         * name alone? A crop's default is a seedling, so a crop remembered by name says nothing of its growth.
         */
        hidesState: name => isCrop(name),
        /**
         * Does memory keep the state each block of this name was seen in? It does for the things it keeps (a
         * chest, a door, a furnace, a cauldron); a plain block is remembered by name alone.
         */
        keepsState: name => Boolean(kindFor(name)),
    };

    return {
        view, tick, canWalkStraight, recordAt, attach,
        /** Is a look-around in progress? */
        get busy() { return pass !== null; },
        /**
         * Has memory taken in what the bot sees now: a look-around from where it stands, facing about the way it
         * faces, gone over to the end? False while one is under way, and when the bot has moved or turned, or
         * something near it changed, since the last one ended (the next tick begins another).
         */
        get viewTakenIn() { return pass === null && Boolean(bot.entity?.position) && perception !== null && lastLookStands(); },

        /** Starts listening for the bot moving, opening containers, digging and placing. start() does this too. */
        listen() {
            if (listening) return;
            listening = true;
            watchContainers();
            for (const [event, listener] of listeners) bot.on?.(event, listener);
        },

        /** Starts recording: the listeners, and the look-around on a timer. */
        start({ intervalMs = 150 } = {}) {
            if (timer) return;
            this.listen();
            timer = setInterval(() => { try { tick(); } catch (error) { console.warn('[world memory] Recorder tick failed:', error.message); } }, intervalMs);
            timer.unref?.(); // never the only thing keeping the process alive
        },

        /** Stops for good and removes every listener it added. */
        stop() {
            clearInterval(timer);
            timer = null;
            for (const [event, listener] of listeners) bot.off?.(event, listener);
            listening = false;
            const watch = containerWatch.get(bot);
            if (watch?.onOpen === onOpen) watch.onOpen = null;
        },
    };
}
