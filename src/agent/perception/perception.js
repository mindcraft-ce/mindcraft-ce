// Perception: what this bot knows about the world right now, under the rules of sight it is given (rules.js).
//
// Mineflayer receives every block in every loaded chunk and every entity the server tracks, walls or no
// walls. Perception is the one place allowed to read that raw data, and it only *returns* what a survival
// player in the bot's place could know:
//   - touch:    the cells the bot's body occupies and their neighbours (a player feels these);
//   - sight:    blocks and entities a straight line from the eye reaches (sight.js), within distance and
//               field of view;
//   - memory:   blocks it saw before, exactly as it remembers them, when the caller hands it a memory
//               (the `memory` option). Without one it remembers nothing out of view;
//   - hearing:  sounds the server actually sent, as "zombie, north-east, close" (never coordinates);
//   - players:  name tags show through walls within 64 blocks unless the player is sneaking, when on screen.
// Whatever must know only what the bot could asks here.
//
// How it answers "what block is there?":
//   - a cell the bot touches or sees right now: the live block (and memory is corrected to match);
//   - a cell out of sight that it saw before: a stand-in built from memory alone, in the exact state it
//     was last seen. The live world is never consulted for it, so the bot can't learn that a crop
//     ripened or a chest vanished while it wasn't looking. That also makes memory work for places whose
//     chunks aren't loaded any more;
//   - anything else: unknown.
//
// What it answers:
//   blockAt(pos)            the block the bot knows there (live or remembered), else null
//   believedAt(x, y, z)     the same for route planning, which also needs "known to be empty" told from "never seen"
//   findBlocks(options)     mineflayer findBlocks options; positions of known matching blocks, nearest first
//   entities()              entities the bot perceives (not itself): the live ones in view, and a stand-in
//                           frozen where it was last seen for one that just slipped out of view
//   liveOf(entity)          the live entity behind such a stand-in, for the reach guard
//   seesCell / seesFace / seesEntity   what is in view this instant, for the reach guard
//   seesPoint(point)        sight alone, this instant: whether a point is in view
//   heard(options)          recent sounds, summarised
//   onHeard(listener)       told of each sound as it arrives, summarised the same way
//   start() / stop()        start listening for sounds; end the service for good and remove its listeners
//                           (a stopped one can't be started again: make a new one)
// Perception tells the memory of each block it is asked about and sees. Looking around to fill a memory
// is the memory's own work.
import Vec3 from 'vec3';
import { boxInView, buildStopsSightTable, createSight, inView, screenOf } from './sight.js';
import { lazyStateTable, scanSection, sectionsInRange } from './block_scan.js';
import { editionOf } from '../edition/index.js';

const PLAYER_EYE_HEIGHT = 1.62;
const NAMETAG_RANGE = 64; // vanilla name tags render through walls up to about this far
const CROUCH_EYE_HEIGHT = 1.27; // mineflayer sets this on players who are sneaking
const NAMETAG_ABOVE = 0.5; // the tag floats about this far above the player's head
// How long a sighting of a mob is kept once it is out of view. Past this it matters to nothing: the stand-in
// grace is seconds, and seenWithin's callers ask about the last second or so. A longer grace keeps them longer.
const SIGHTINGS_KEPT_MS = 60_000;

/** 8-way compass direction and a rough distance, the way a player hears a sound. Never coordinates. */
export function describeDirection(from, to) {
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
    const flat = Math.hypot(dx, dz);
    const names = ['south', 'south-west', 'west', 'north-west', 'north', 'north-east', 'east', 'south-east'];
    // atan2(-dx, dz): 0 is south (+z), going clockwise through west (-x), north (-z), east (+x).
    const angle = Math.atan2(-dx, dz);
    const index = ((Math.round(angle / (Math.PI / 4)) % 8) + 8) % 8;
    const direction = flat < 1.5 ? (dy > 0 ? 'above' : dy < 0 ? 'below' : 'here') : names[index];
    const distance = Math.hypot(dx, dy, dz);
    const howFar = distance <= 4 ? 'very close' : distance <= 10 ? 'close' : distance <= 20 ? 'near' : 'far';
    const vertical = flat >= 1.5 && dy > 4 ? ', above' : flat >= 1.5 && dy < -4 ? ', below' : '';
    return { direction, distance: howFar, text: `${direction}${vertical}, ${howFar}` };
}

// Blocks whose opening and closing a player hears, by the word in their sound's name. Every kind of
// wooden door, trapdoor and fence gate has its own sound, so those are matched by how the word ends.
const CONTAINER_SOUNDS = { chest: 'chest', trapped_chest: 'chest', ender_chest: 'ender_chest',
    barrel: 'barrel', shulker_box: 'shulker_box' };
function openedBlock(word) {
    if (word.startsWith('copper_chest')) return 'chest'; // and its weathered and oxidized sounds
    if (word.endsWith('trapdoor')) return 'trapdoor';
    if (word.endsWith('door')) return 'door';
    if (word.endsWith('fence_gate')) return 'fence_gate';
    return CONTAINER_SOUNDS[word] ?? null;
}

/**
 * The kinds of sound that don't come from a mob the bot could look at, and how `heard` treats them:
 * a door or chest is "seen" when the spot it sounded from is in view; footsteps, when a mob is standing
 * there; an explosion is news even in plain view.
 */
export const SOUND_SOURCES = Object.freeze({ block: 'block', footsteps: 'footsteps', explosion: 'explosion', mob: 'mob' });
export function soundSource(subject) {
    if (subject === 'explosion') return SOUND_SOURCES.explosion;
    if (subject === 'footsteps') return SOUND_SOURCES.footsteps;
    if (/ \((opened|closed)\)$/.test(subject)) return SOUND_SOURCES.block;
    return SOUND_SOURCES.mob;
}

// Sounds named for something other than a mob the bot could look at: the sounds every hostile mob shares (which
// say nothing of its kind), things hung up or set down, and what is thrown or shot. Those whose first word is
// enough are matched by it ("item" covers item frames, "experience" the orb and the bottle).
const NOT_MOBS_BY_FIRST_WORD = ['player', 'generic', 'item', 'experience', 'arrow', 'fishing', 'firework', 'lightning',
    'boat', 'minecart'];
const NOT_MOBS = new Set(['hostile', 'fish', 'painting', 'glow_item_frame', 'armor_stand', 'cushion', 'egg', 'snowball',
    'ender_pearl', 'ender_eye', 'splash_potion', 'lingering_potion', 'wind_charge', 'dragon_fireball', 'shulker_bullet',
    'evoker_fangs']);
// Sounds named differently from the mob that makes them: a spelling of their own, a baby, or one variety of the mob.
const MOB_OF_SOUND = { puffer_fish: 'pufferfish', ghastling: 'happy_ghast', small_sulfur_cube: 'sulfur_cube',
    cat_royal: 'cat', chicken_picky: 'chicken', cow_moody: 'cow', pig_big: 'pig', pig_mini: 'pig' };
const MOB_VARIETIES = ['wolf', 'copper_golem']; // "wolf_angry", "copper_golem_oxidized"

/** The mob, by its entity name, that a sound's subject word stands for, or null when it isn't one. */
function mobOfSound(word) {
    if (NOT_MOBS.has(word) || NOT_MOBS_BY_FIRST_WORD.includes(word.split('_')[0])) return null;
    if (word.startsWith('baby_')) return mobOfSound(word.slice('baby_'.length));
    if (MOB_OF_SOUND[word]) return MOB_OF_SOUND[word];
    return MOB_VARIETIES.find(mob => word.startsWith(`${mob}_`)) ?? word;
}

/**
 * Turns a sound name into what made it, or null for one not worth telling the model about. Mobs by
 * their kind ("minecraft:entity.zombie.ambient" is "zombie"); doors, trapdoors, fence gates and
 * containers by what happened to them ("door (opened)"); a block's step sound, which the server plays
 * for a mob walking on it, as "footsteps"; and "explosion". Other players' footsteps never arrive:
 * each player's own game plays them, the server doesn't send them.
 */
export function soundSubject(soundName) {
    const raw = String(soundName).replace(/^minecraft:/, '');
    if (raw === 'entity.generic.explode') return 'explosion';
    const opened = raw.match(/^block\.([a-z_]+)\.(open|close)$/);
    if (opened) {
        const what = openedBlock(opened[1]);
        return what ? `${what} (${opened[2] === 'open' ? 'opened' : 'closed'})` : null;
    }
    if (/^block\.[a-z_]+\.step$/.test(raw)) return 'footsteps';
    // The mob is the part between the first two dots, underscores and all: "entity.iron_golem.attack" is an
    // iron golem, and "entity.zombie.break_wooden_door" a zombie. It is told by its entity name, so a mob in
    // view can be matched to what was heard. A lit TNT's hiss is kept too: it is as much news as a creeper's.
    const match = raw.match(/^entity\.([a-z_]+)\./);
    if (!match) return null;
    const what = mobOfSound(match[1]);
    if (!what) return null;
    // A creeper's hiss and a bow's twang are told apart from the mob's other noises, as a player hears them.
    if (/\.primed$/.test(raw)) return `${what} (hissing)`;
    if (/\.shoot$/.test(raw)) return `${what} (shooting)`;
    return what;
}

// What a block has from its place in the world rather than from its state: where it is, the light and biome
// there, and what a block entity there holds.
const PLACE_FIELDS = ['position', 'light', 'skyLight', 'biome', 'blockEntity'];

/**
 * Whether a block like this one could pass `test`, judged on a block with no place in the world. A test that
 * reads where the block is, or anything that comes from there, can't be judged that way, and neither can one
 * that throws: both answer "maybe", and each real block is then shown to the test where it is.
 * @param {object} block - a block built from a state alone; its place fields are replaced
 * @param {(block: object) => any} test
 * @returns {boolean}
 */
function couldPass(block, test) {
    let readPlace = false;
    for (const field of PLACE_FIELDS) {
        Object.defineProperty(block, field, { get() { readPlace = true; return undefined; }, configurable: true, enumerable: true });
    }
    try {
        return Boolean(test(block)) || readPlace;
    } catch {
        return true;
    }
}

// How many matching cells a block search looks at between readings of the clock for its time budget.
const CELLS_PER_CLOCK_READ = 16;
// The sections within this many blocks of the search's centre are always looked over in full, whatever the time
// budget: it is a safety net for huge searches, and a busy machine must not leave the bot blind to what is beside it.
const ALWAYS_SEARCHED = 8;

/**
 * @param {object} options
 * @param {object} options.bot - the mineflayer bot
 * @param {object} options.rules - the rules of sight (rules.js `sightRules`)
 * @param {object} [options.memory] - what the bot remembers, as a handful of functions:
 *   `get(x, y, z)` gives what it believes is at a cell ({ x, y, z, name, lastSeen }, with `stateId` or
 *   `state` when the state was seen) or null; `recall({ names, accepts, point, maxDistance, count })` gives
 *   the nearest remembered blocks of those names, or of the names `accepts` passes; `sawOpen(x, y, z)`
 *   says whether it remembers open space there; `observeBlock(pos, name, 'observed', stateId)` is told of
 *   a block in view; `observeCell(pos, name)` is told that a remembered cell now holds something else; and
 *   `hidesState(name)`, if it is there, says whether a block remembered by name alone must not claim its
 *   default state (a crop's default is a seedling); and `keepsState(name)`, if it is there, says whether it
 *   keeps the state each block of that name was seen in, so a search may find one in a state other than
 *   the block's resting one.
 *   Without a memory the bot only knows what it touches and sees now
 * @param {function} [options.getStateId] - (x, y, z) => state id or null; defaults to a fast live reader
 * @param {function} [options.getColumn] - (chunkX, chunkZ) => chunk column or null; defaults to the bot's world
 * @param {function} [options.now] - wall clock in ms, for memory and "how long ago"
 * @param {function} [options.clock] - fine-grained clock in ms, for the time budgets below
 * @param {number} [options.permanenceMs] - how long a mob that slips out of view stays known
 * @param {number} [options.searchBudgetMs] - most time one findBlocks() may spend scanning
 * @param {function} [options.warn] - where a search cut short by that budget is reported
 */
export function createPerception({ bot, rules, memory = null, getStateId = null, getColumn = null, now = Date.now,
    clock = () => performance.now(), permanenceMs = 3000, searchBudgetMs = 200, warn = console.warn } = {}) {
    const edition = editionOf(bot.registry);
    const liveReader = getStateId ? null : liveStateReader(bot, edition);
    const readState = getStateId ?? liveReader.read;
    const columnAt = getColumn ?? ((cx, cz) => bot.world.getColumn(cx, cz));
    const stopsSight = buildStopsSightTable(bot.registry);
    const sight = createSight({ getStateId: readState, stopsSight });
    const blockSightDistance = rules.sight_distance === 'server' ? Infinity : rules.sight_distance;
    const narrowView = (rules.fov_degrees ?? 360) < 360;
    const nameOfState = stateId => bot.registry.blocksByStateId[stateId]?.name;

    const lastSeenEntity = new Map(); // entity id -> { at, x, y, z, yaw, pitch }: when and where last seen
    const sightingsKeptMs = Math.max(permanenceMs, SIGHTINGS_KEPT_MS);
    let lastSweep = -Infinity;
    const standIns = new Map(); // entity id -> the stand-in handed out while it is out of view
    const liveBehind = new WeakMap(); // stand-in -> the live entity
    const stillOut = new Set(); // ids handed out as stand-ins in the current entities() pass

    // Searches cut short by the time budget. A cut search still answers with the nearest it found, so
    // nothing fails: without a count and a line in the log, a budget that trips all the time (a slow
    // machine, a huge radius) would only show as a bot that misses blocks a little farther out.
    let searchesCut = 0, cutsSinceWarning = 0, lastWarning = -Infinity;
    function noteSearchCut(maxDistance) {
        searchesCut++;
        cutsSinceWarning++;
        const at = clock();
        if (at - lastWarning < 60_000) return; // at most one line a minute, saying how many since the last
        warn(`[perception] A block search within ${maxDistance} blocks ran out of its ${searchBudgetMs} ms and answered from what it had scanned`
            + (cutsSinceWarning > 1 ? ` (${cutsSinceWarning} searches cut short since the last note).` : '.'));
        lastWarning = at;
        cutsSinceWarning = 0;
    }
    const heardLog = [];

    // ---- Where the bot is looking from, worked out once at the start of each query ----
    //
    // Sight answers are cached for as long as the eye stays put, because a search asks about the same
    // cells many times. The cache is thrown away when the eye moves (or turns, under a narrowed field
    // of view) and when the world changes: without that, an ore uncovered by digging while standing
    // still would stay "not visible".
    const visibility = new Map(); // cell (packed into one number, relative to the eye's cell) -> boolean
    let eyeNow = null, viewOpts = null;
    let feetX = 0, feetY = 0, feetZ = 0;
    let cacheX = 0, cacheY = 0, cacheZ = 0;
    let cacheEye = null, cacheYaw = NaN, cachePitch = NaN, cacheStale = true;
    let screen = null, screenYaw = NaN, screenPitch = NaN; // the view, under a narrowed field of view
    const invalidate = () => { cacheStale = true; };

    function eye() {
        const p = bot.entity.position;
        return { x: p.x, y: p.y + (bot.entity.eyeHeight ?? PLAYER_EYE_HEIGHT), z: p.z };
    }

    function beginLook() {
        const e = eye();
        const yaw = bot.entity.yaw ?? 0, pitch = bot.entity.pitch ?? 0;
        const turned = narrowView && (yaw !== cacheYaw || pitch !== cachePitch);
        if (cacheStale || turned || !cacheEye || e.x !== cacheEye.x || e.y !== cacheEye.y || e.z !== cacheEye.z) {
            visibility.clear();
            cacheEye = e; cacheYaw = yaw; cachePitch = pitch; cacheStale = false;
            cacheX = Math.floor(e.x); cacheY = Math.floor(e.y); cacheZ = Math.floor(e.z);
        }
        eyeNow = e;
        // The screen is worked out once per facing, not per question.
        if (narrowView && (yaw !== screenYaw || pitch !== screenPitch || !screen)) {
            screen = screenOf(yaw, pitch, rules.fov_degrees);
            screenYaw = yaw; screenPitch = pitch;
        }
        viewOpts = narrowView ? { maxDistance: blockSightDistance, screen } : { maxDistance: blockSightDistance };
        const p = bot.entity.position;
        feetX = Math.floor(p.x); feetY = Math.floor(p.y); feetZ = Math.floor(p.z);
    }

    /** Touch: the cells the body is in (feet, head), the ones just below and above, and the four beside each. */
    function touching(x, y, z) {
        const sideways = Math.abs(x - feetX) + Math.abs(z - feetZ);
        const dy = y - feetY;
        if (sideways === 0) return dy >= -1 && dy <= 2;
        return sideways === 1 && (dy === 0 || dy === 1);
    }

    /** Sight only: is this cell visible from the eye right now? */
    function visibleNow(x, y, z) {
        if (rules.sight === 'all') return true;
        const dx = x - cacheX + 512, dy = y - cacheY + 512, dz = z - cacheZ + 512;
        const cacheable = dx >= 0 && dx < 1024 && dy >= 0 && dy < 1024 && dz >= 0 && dz < 1024;
        const key = (dx * 1024 + dy) * 1024 + dz;
        if (cacheable) {
            const known = visibility.get(key);
            if (known !== undefined) return known;
        }
        let seen;
        if (rules.sight === 'open_face') {
            // No line to the block, but it must still be on screen: some of the cell, as a block seen in part.
            seen = sight.hasOpenFace(x, y, z)
                && Math.hypot(x + 0.5 - eyeNow.x, y + 0.5 - eyeNow.y, z + 0.5 - eyeNow.z) <= blockSightDistance
                && (!narrowView || boxInView(eyeNow, x, y, z, x + 1, y + 1, z + 1, viewOpts) !== 'none');
        } else if (sight.blocksSight(x, y, z)) {
            // A solid block with no open side can't be seen from anywhere: six lookups, no rays.
            seen = sight.hasOpenFace(x, y, z) && Boolean(sight.canSeeBlock(eyeNow, x, y, z, viewOpts));
        } else {
            // See-through cells (air, water, glass, a chest): the middle of the cell, or any face.
            seen = sight.canSeePoint(eyeNow, { x: x + 0.5, y: y + 0.5, z: z + 0.5 }, viewOpts)
                || Boolean(sight.canSeeBlock(eyeNow, x, y, z, viewOpts));
        }
        if (cacheable) visibility.set(key, seen);
        return seen;
    }

    /** Does the bot perceive this cell right now, by touch or by sight? */
    const perceivable = (x, y, z) => touching(x, y, z) || visibleNow(x, y, z);

    // ---- Memory ----

    // The bot is looking at this cell right now: memory is told what is there.
    function noteSeen(x, y, z, name, stateId) {
        memory?.observeBlock({ x, y, z }, name, 'observed', stateId);
    }

    // Every live block shares one class, which can also build a block from a bare state id. Found lazily
    // from the first loaded block, so this module needs no direct dependency on prismarine-block.
    let BlockClass;
    function blockClass() {
        if (BlockClass === undefined) {
            const sample = bot.blockAt(bot.entity.position);
            if (!sample) return null; // nothing loaded yet; look again next time
            BlockClass = typeof sample.constructor?.fromStateId === 'function' ? sample.constructor : null;
        }
        return BlockClass;
    }

    /** A block built purely from a memory entry: what the bot believes is there. */
    function standIn(entry) {
        const type = bot.registry.blocksByName[entry.name];
        if (!type) return null;
        // A saved state id is trusted only while it still means the same block; ids shift between game
        // versions. Properties kept by name (`state`) survive a game update.
        const stateId = Number.isInteger(entry.stateId) && nameOfState(entry.stateId) === entry.name ? entry.stateId
            : entry.state ? edition.stateOfProps(bot.registry, entry.name, entry.state)
            : (type.defaultState ?? type.minStateId);
        const Block = blockClass();
        const block = Block ? Block.fromStateId(stateId, 0) : {
            name: type.name, type: type.id, stateId, displayName: type.displayName, hardness: type.hardness,
            diggable: type.diggable, boundingBox: type.boundingBox,
        };
        block.position = new Vec3(entry.x, entry.y, entry.z);
        block.rememberedAt = entry.lastSeen; // marks it as memory, and says how old the memory is
        // Memory keeps an ordinary block's name, not its state, so the stand-in is in the block's default
        // state. For some blocks that would claim a fact, and memory says which: a crop's default is a seedling,
        // and a search for ripe wheat would pass over every field out of view as young. Such a block says
        // nothing of its state.
        const stateKnown = (Number.isInteger(entry.stateId) && nameOfState(entry.stateId) === entry.name) || Boolean(entry.state);
        if (!stateKnown && memory?.hidesState?.(entry.name)) block.getProperties = () => ({});
        return block;
    }

    function remembered(x, y, z) {
        const entry = memory?.get(x, y, z);
        if (!entry || entry.provenance === 'gone' || entry.provenance === 'reported') return null;
        return standIn(entry);
    }

    // ---- Blocks ----

    function blockAt(pos) {
        if (!bot.entity?.position) return null;
        beginLook();
        const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z);
        const live = bot.blockAt(new Vec3(x, y, z));
        if (live && perceivable(x, y, z)) {
            noteSeen(x, y, z, live.name, live.stateId);
            return live;
        }
        return remembered(x, y, z);
    }

    /**
     * What the bot believes fills a cell, for planning a route. Unlike blockAt it tells
     * "I know this is empty" from "I have never seen this", which is the difference between a drop and
     * ground the bot simply has not looked at yet.
     *
     *   - a cell it touches, or sees right now within `range` blocks: the live block. A route search asks
     *     about thousands of cells, and a sight check on a far one is a long line to walk, so beyond
     *     `range` only memory answers. With `sight: "all"` there is no limit, as there is none on sight;
     *   - a block it remembers: a stand-in built from memory, as in blockAt;
     *   - a cell it remembers as open space: a stand-in block of air;
     *   - anything else: null, never seen.
     *
     * @returns {object|null}
     */
    function believedAt(x, y, z, range = Infinity) {
        if (!bot.entity?.position) return null;
        beginLook();
        const inRange = rules.sight === 'all'
            || (x + 0.5 - eyeNow.x) ** 2 + (y + 0.5 - eyeNow.y) ** 2 + (z + 0.5 - eyeNow.z) ** 2 <= range * range;
        if (touching(x, y, z) || (inRange && visibleNow(x, y, z))) {
            const live = bot.blockAt(new Vec3(x, y, z));
            if (live) {
                noteSeen(x, y, z, live.name, live.stateId);
                return live;
            }
        }
        return remembered(x, y, z) ?? (memory?.sawOpen(x, y, z) ? standIn({ name: 'air', x, y, z, lastSeen: 0 }) : null);
    }

    const worldBounds = () => {
        const minY = bot.game?.minY ?? -64;
        return { minY, maxY: minY + (bot.game?.height ?? 384) - 1 };
    };
    const nearestFirst = (a, b) => a.d2 - b.d2;

    /**
     * Positions of blocks the bot knows about that match, nearest first. Takes mineflayer's findBlocks
     * options: `matching` (a block id, a list of ids, or a predicate), `maxDistance`, `count`, `point`.
     *
     * Two sources, merged by distance: cells perceived right now (found by scanning the loaded chunks
     * and keeping only what touch or sight reaches), and remembered blocks that are out of sight.
     */
    function findBlocks(options = {}) {
        if (!bot.entity?.position) return [];
        beginLook();
        const { matching, maxDistance = 16, count = 1 } = options;
        const point = options.point ?? bot.entity.position;
        const ox = Math.floor(point.x), oy = Math.floor(point.y), oz = Math.floor(point.z);
        const r2 = maxDistance * maxDistance;
        const byType = typeof matching !== 'function';
        const ids = byType ? [].concat(matching) : null;
        const extra = typeof options.useExtraInfo === 'function' ? options.useExtraInfo : null;
        const needsBlock = !byType || extra !== null; // a predicate has to be shown the real block
        const accepts = block => Boolean(block) && (byType || Boolean(matching(block))) && (!extra || Boolean(extra(block)));

        // "Could a block in this state match at all?" is decided once per state, not once per cell, on a
        // block built from the bare state. A predicate that looks at where the block is can't be judged on
        // it: such a state is a "maybe", and each real block decides (couldPass).
        const mayMatch = lazyStateTable(bot.registry, stateId => {
            const type = bot.registry.blocksByStateId[stateId];
            if (!type) return false;
            if (byType) return ids.includes(type.id);
            const Block = blockClass();
            if (!Block) return true;
            return couldPass(Block.fromStateId(stateId, 0), matching);
        });

        let found = [];
        let worst = Infinity; // squared distance of the count-th nearest so far
        const { minY, maxY } = worldBounds();
        const deadline = clock() + searchBudgetMs;
        // The clock is read before each section and every few cells inside one: a section full of matching
        // cells, each with its own look, can take far longer than the budget by itself.
        let visits = 0, outOfTime = false;
        const pastDeadline = () => (outOfTime ||= clock() > deadline);
        for (const section of sectionsInRange({ x: ox, y: oy, z: oz }, maxDistance, minY, maxY)) {
            const nearBy = section.minDistSq <= ALWAYS_SEARCHED * ALWAYS_SEARCHED;
            // Sections come nearest first, so once enough are found and the next section is farther than
            // all of them, nothing better is left. The time budget is a safety net for huge searches:
            // what was found so far is still the nearest known within the part that was scanned.
            if (found.length >= count && section.minDistSq > worst) break;
            if (!nearBy && pastDeadline()) break;
            const column = columnAt(section.cx, section.cz);
            if (!column) continue;
            scanSection(edition, column, section.cx, section.sy, section.cz, minY, mayMatch, (x, y, z, stateId) => {
                if (!nearBy && ++visits % CELLS_PER_CLOCK_READ === 0 && pastDeadline()) return true;
                const d2 = (x - ox) ** 2 + (y - oy) ** 2 + (z - oz) ** 2;
                if (d2 > r2 || !perceivable(x, y, z)) return;
                if (needsBlock && !accepts(bot.blockAt(new Vec3(x, y, z)))) return;
                memory?.observeBlock({ x, y, z }, nameOfState(stateId), 'observed', stateId);
                found.push({ x, y, z, d2 });
            });
            if (found.length >= count) {
                found.sort(nearestFirst);
                found.length = count;
                worst = found[count - 1].d2;
            }
            if (outOfTime) break;
        }
        if (outOfTime) noteSearchCut(maxDistance);

        // Remembered blocks that are out of sight (or in chunks that aren't loaded any more).
        if (memory) {
            const names = byType ? ids.map(id => bot.registry.blocks[id]?.name).filter(Boolean) : null;
            // Memory holds every block the bot has seen, so it is asked for the nearest few that could
            // match; for a predicate, "could match" is judged per block name on a stand-in block with no
            // place in the world, as mayMatch judges a state (couldPass). Each remembered block is then shown
            // to the predicate where it really is.
            //
            // The stand-in is the block at rest: a crop just planted, a furnace unlit. Where memory keeps the
            // state each one was seen in, a predicate that turns the resting block away may still take one
            // of those, so such a name could match when any of its states could.
            const couldMatch = name => {
                const block = standIn({ name, x: ox, y: oy, z: oz, lastSeen: 0 });
                if (!block) return false;
                if (couldPass(block, accepts)) return true;
                return Boolean(memory.keepsState?.(name)) && edition.stateIdsOf(bot.registry.blocksByName[name]).some(mayMatch);
            };
            const entries = memory.recall({ names, point: { x: ox, y: oy, z: oz }, maxDistance, count: count + found.length,
                accepts: couldMatch });
            const have = entries.length ? new Set(found.map(f => `${f.x},${f.y},${f.z}`)) : null;
            for (const entry of entries) {
                const d2 = (entry.x - ox) ** 2 + (entry.y - oy) ** 2 + (entry.z - oz) ** 2;
                if (d2 > r2 || have.has(`${entry.x},${entry.y},${entry.z}`)) continue;
                let block;
                if (perceivable(entry.x, entry.y, entry.z)) {
                    // In view right now, so the live world is the truth and memory gets corrected.
                    block = bot.blockAt(new Vec3(entry.x, entry.y, entry.z));
                    if (!block) continue;
                    if (block.name !== entry.name) { memory.observeCell(entry, block.name); continue; }
                } else {
                    block = standIn(entry);
                }
                if (!block || (byType && !ids.includes(block.type)) || (needsBlock && !accepts(block))) continue;
                found.push({ x: entry.x, y: entry.y, z: entry.z, d2 });
            }
        }
        found.sort(nearestFirst);
        return found.slice(0, count).map(f => new Vec3(f.x, f.y, f.z));
    }

    // ---- Entities ----

    // Sightings too old to matter are dropped, at most once a second, so the list holds only recent ones
    // however many mobs come and go while the bot stays in one place.
    function forgetOldSightings(t) {
        if (t - lastSweep < 1000) return;
        lastSweep = t;
        for (const [id, seen] of lastSeenEntity) if (t - seen.at > sightingsKeptMs) lastSeenEntity.delete(id);
    }

    // An entity the server no longer tracks (dead, despawned, gone out of range) is forgotten at once.
    function forgetEntity(entity) {
        if (entity?.id === undefined) return;
        lastSeenEntity.delete(entity.id);
        standIns.delete(entity.id);
    }

    function entities() {
        if (!bot.entity?.position) return [];
        beginLook();
        const here = bot.entity.position;
        const t = now();
        forgetOldSightings(t);
        const entityView = { ...viewOpts, maxDistance: rules.entity_distance };
        const out = [];
        for (const entity of Object.values(bot.entities)) {
            if (entity === bot.entity || !entity.position) continue;
            const distance = entity.position.distanceTo(here);
            let known = false;
            if (entity.type === 'player' && rules.players_through_walls === 'nametag'
                && distance <= NAMETAG_RANGE && entity.eyeHeight !== CROUCH_EYE_HEIGHT && nameTagOnScreen(entity)) {
                known = true; // a standing player's name tag shows through walls, when it is on screen
            } else if (rules.sight === 'all' && distance <= rules.entity_distance) {
                known = true;
            } else if (distance <= rules.entity_distance && sight.canSeeEntity(eyeNow, entity, entityView)) {
                known = true;
            }
            if (known) {
                const p = entity.position;
                lastSeenEntity.set(entity.id, { at: t, x: p.x, y: p.y, z: p.z, yaw: entity.yaw, pitch: entity.pitch });
                out.push(entity);
                continue;
            }
            const seen = lastSeenEntity.get(entity.id);
            if (seen && t - seen.at <= permanenceMs) out.push(standInFor(entity, seen)); // just slipped out of view
        }
        // Stand-ins last only while their mob is out of view and still remembered.
        for (const id of standIns.keys()) if (!stillOut.has(id)) standIns.delete(id);
        stillOut.clear();
        return out;
    }

    /**
     * Is a player's name tag, or the player under it, on screen? The game draws the tag through walls, but
     * only where the screen shows: one behind the bot is not seen. Walls don't matter here, so this is the
     * screen alone, no ray. Under a view all around, it always is.
     */
    function nameTagOnScreen(entity) {
        if (!narrowView) return true;
        const { x, y, z } = entity.position;
        const height = entity.height ?? 1.8;
        return [height + NAMETAG_ABOVE, height * 0.9, height * 0.5].some(up => inView(eyeNow, { x, y: y + up, z }, viewOpts));
    }

    /**
     * A mob that slipped out of view is still known for a moment, so reflexes don't flicker when it walks
     * behind a tree. But a player who loses sight of it knows only where it was, not where it has gone:
     * handing out the live entity would let a skill follow it behind the wall. So it is handed out as a
     * stand-in, standing still where it was last seen. Everything else (its id, kind, size) reads through
     * to the live entity. The same stand-in is handed out for as long as the mob stays out of view, so a
     * caller that keeps it can still find it in the next list.
     */
    function standInFor(entity, seen) {
        stillOut.add(entity.id);
        const kept = standIns.get(entity.id);
        if (kept && liveBehind.get(kept) === entity && kept.lastSeenAt === seen.at) return kept;
        const standIn = Object.freeze(Object.create(entity, {
            position: { value: new Vec3(seen.x, seen.y, seen.z), enumerable: true },
            velocity: { value: new Vec3(0, 0, 0), enumerable: true },
            yaw: { value: seen.yaw, enumerable: true },
            pitch: { value: seen.pitch, enumerable: true },
            lastSeenAt: { value: seen.at },
        }));
        liveBehind.set(standIn, entity);
        standIns.set(entity.id, standIn);
        return standIn;
    }

    /** The live entity behind a stand-in from entities(); anything else is returned as it is. */
    const liveOf = entity => liveBehind.get(entity) ?? entity;

    // ---- Hearing ----
    //
    // Built from the sounds the server sends, which the edition seam reads (src/agent/edition/): a server
    // only sends a sound to players close enough to hear it, so this is what a player with subtitles on
    // would get.

    const heardListeners = new Set();

    function hearSound(soundName, position) {
        const subject = soundSubject(soundName);
        if (!subject || !position || !bot.entity?.position) return;
        if (Math.hypot(position.x - bot.entity.position.x, position.y - bot.entity.position.y, position.z - bot.entity.position.z) > rules.hearing_radius) return;
        const sound = { subject, source: soundSource(subject), position: { x: position.x, y: position.y, z: position.z }, at: now() };
        heardLog.push(sound);
        if (heardLog.length > 50) heardLog.shift();
        if (!heardListeners.size) return;
        // A listener gets what heard() gives for this one sound, and nothing more: no position. Whether the
        // source is in view is worked out only if a listener asks, since that means looking around.
        let inView = null;
        const told = describeSound(sound, bot.entity.position, () => (inView ??= entities()));
        for (const listener of heardListeners) {
            try { listener(told); } catch (error) { warn(`[perception] A listener for sounds failed: ${error.message}`); }
        }
    }

    /** Where a point is from the bot's facing: in front, to its left or right, or behind it. Null overhead. */
    function sideOf(here, point) {
        const dx = point.x - here.x, dz = point.z - here.z;
        if (Math.hypot(dx, dz) < 1.5) return null;
        const yaw = bot.entity.yaw ?? 0;
        // The angle from the facing round to the sound; mineflayer's yaw grows toward the west (the left).
        const toward = Math.atan2(-dx, -dz);
        const off = ((toward - yaw) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
        const halfWidth = (screen?.widthDegrees ?? 102) / 2 * Math.PI / 180;
        if (Math.abs(off) <= halfWidth) return 'in front of you';
        if (Math.abs(off) >= 3 * Math.PI / 4) return 'behind you';
        return off > 0 ? 'to your left' : 'to your right';
    }

    /**
     * Calls `listener(sound)` the moment each sound is heard, with what heard() would list for it:
     * subject, direction, distance band, `seen`, `news`, `text`. Never where it came from. A reflex that
     * must react to a creeper's hiss faster than its next round uses this.
     * @returns {() => void} stops listening
     */
    function onHeard(listener) {
        heardListeners.add(listener);
        return () => heardListeners.delete(listener);
    }

    // One sound as heard() reports it. `inView` gives the entities in view, asked for only when needed.
    function describeSound(sound, here, inView) {
        const where = describeDirection(here, sound.position);
        // Through a player's screen, which side of the bot it came from as well: "behind you" is what a player
        // makes of a sound, and what tells the model to turn. The compass way stays: it is fair (the debug
        // screen shows the facing), and the glance turns by it.
        const side = narrowView ? sideOf(here, sound.position) : null;
        if (side) where.text = `${side}, ${where.text}`;
        const kind = sound.subject.replace(/ \(.*$/, '');
        const near = (p, range) => Math.hypot(p.x - sound.position.x, p.y - sound.position.y, p.z - sound.position.z) <= range;
        let seen = null;
        const seenNow = () => {
            if (seen !== null) return seen;
            if (sound.source === SOUND_SOURCES.block) seen = seesCellNow(sound.position);
            else if (sound.source === SOUND_SOURCES.footsteps) seen = inView().some(e => near(e.position, 2));
            else if (sound.source === SOUND_SOURCES.explosion) seen = false;
            else seen = inView().some(e => e.name === kind && near(e.position, 4));
            return seen;
        };
        const news = sound.source === SOUND_SOURCES.explosion || / \(hissing\)$/.test(sound.subject);
        const out = { subject: sound.subject, ...where, news };
        Object.defineProperty(out, 'seen', { get: seenNow, enumerable: true });
        return out;
    }

    /**
     * What the bot heard recently: subject, direction and rough distance, newest first, no coordinates.
     * Two cows in different directions are two entries. `seen` says whether the source is in view (a mob
     * of that kind standing where the sound came from, or the spot a door or chest sounded from), so
     * callers can leave out noises whose source the bot can already see. `news` marks a sound worth
     * telling even then: a creeper's hiss, an explosion.
     */
    function heard({ withinMs = 10000 } = {}) {
        if (!bot.entity?.position) return []; // not in the world yet: nothing heard
        const t = now();
        const here = bot.entity.position;
        const inView = entities();
        const latest = new Map();
        for (const sound of heardLog) {
            if (t - sound.at > withinMs) continue;
            const { seen, ...told } = describeSound(sound, here, () => inView);
            latest.set(`${sound.subject}|${told.direction}`, { ...told, seen, at: sound.at });
        }
        return [...latest.values()].sort((a, b) => b.at - a.at)
            .map(({ at, ...sound }) => ({ ...sound, secondsAgo: Math.round((t - at) / 1000) }));
    }

    const seesCellNow = p => {
        beginLook();
        return perceivable(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
    };

    // ---- Lifetime ----

    let stopHearing = null, stopped = false;
    // Anything that changes the world makes cached sight answers stale.
    const worldEvents = ['blockUpdate', 'chunkColumnLoad', 'chunkColumnUnload'];
    for (const event of worldEvents) bot.on?.(event, invalidate);
    bot.on?.('entityGone', forgetEntity);

    /**
     * Starts listening for the sounds the server sends. Not after stop(): by then the service has let go of
     * the world's changes, so its sight answers would go stale. A caller that needs it again makes a new one.
     */
    function start() {
        if (stopped) throw new Error('This perception was stopped for good; create a new one with createPerception.');
        if (stopHearing) return;
        stopHearing = edition.onSound(bot, hearSound);
    }

    /** Ends the service for good and removes every listener it added. */
    function stop() {
        stopped = true;
        stopHearing?.();
        stopHearing = null;
        for (const event of worldEvents) bot.off?.(event, invalidate);
        bot.off?.('entityGone', forgetEntity);
        liveReader?.dispose();
    }

    return {
        eye, blockAt, believedAt, findBlocks, entities, liveOf, heard, onHeard, start, stop, hearSound, invalidate,
        canSeeBlock: pos => {
            beginLook();
            return sight.canSeeBlock(eyeNow, Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z), viewOpts);
        },
        /** Touch or sight, right now (no memory): can the bot perceive this cell as it stands? */
        seesCell: pos => {
            beginLook();
            return perceivable(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
        },
        /** Sight only, right now (no touch, no memory): can the bot see this point? */
        seesPoint: point => {
            if (rules.sight === 'all') return true;
            beginLook();
            return sight.canSeePoint(eyeNow, point, viewOpts);
        },
        /** Is this one side of a block in view? `face` is a unit normal with x, y, z. */
        seesFace: (pos, face) => {
            beginLook();
            return Boolean(sight.canSeeBlock(eyeNow, Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z),
                { ...viewOpts, face: [Math.sign(face.x), Math.sign(face.y), Math.sign(face.z)] }));
        },
        /**
         * Was this entity in view at some moment within the last `ms`? In view now counts. For hits the
         * combat plugin times on its own: a mob that slips behind a tree mid-swing may still be struck,
         * one sealed behind a wall may not. Sightings are kept for a minute (or the stand-in grace, if longer),
         * so a longer `ms` asks no more than that.
         */
        seenWithin: (entity, ms) => {
            const live = liveOf(entity);
            if (rules.sight === 'all') return true;
            beginLook();
            if (sight.canSeeEntity(eyeNow, live, { ...viewOpts, maxDistance: rules.entity_distance })) {
                const p = live.position;
                lastSeenEntity.set(live.id, { at: now(), x: p.x, y: p.y, z: p.z, yaw: live.yaw, pitch: live.pitch });
                return true;
            }
            const seen = lastSeenEntity.get(live.id);
            return Boolean(seen) && now() - seen.at <= ms;
        },
        /** Is this entity in view right now? No name-tag rule and no "just slipped out of view" grace. */
        seesEntity: entity => {
            entity = liveOf(entity); // a stand-in's own spot is where the mob was, not where it is
            beginLook();
            return rules.sight === 'all' || sight.canSeeEntity(eyeNow, entity, { ...viewOpts, maxDistance: rules.entity_distance });
        },
        /**
         * The screen the bot sees through right now (sight.js `screenOf`), or null when it sees all around.
         * A memory that looks around for itself looks with it, so it holds only what was in view.
         */
        screenNow: () => {
            if (!narrowView || !bot.entity?.position) return null;
            beginLook();
            return screen;
        },
        /**
         * Entities a turn of the head would show: within `maxDistance` and in a clear line from the eye,
         * whichever way the bot faces now. Only for a guard that must not let a turn of the head sweep
         * over an enderman's eyes. That is fair: an enderman's eyes are at the middle of the
         * screen of any look that would stare at them, so the moment the bot looks, it sees it. Nothing
         * may use this to know what is behind the bot.
         */
        entitiesInSightAnyWay: (maxDistance, filter = () => true) => {
            if (!bot.entity?.position) return [];
            beginLook();
            const all = { maxDistance };
            return Object.values(bot.entities).filter(entity => entity !== bot.entity && entity.position && filter(entity)
                && (rules.sight === 'all' ? entity.position.distanceTo(bot.entity.position) <= maxDistance
                    : sight.canSeeEntity(eyeNow, entity, all)));
        },
        knowsCell: pos => blockAt(pos) !== null,
        /**
         * Counts for live runs: `searchesCut` is how many block searches ran out of their time budget, and
         * `sightingsKept` how many mobs it holds a recent sighting of.
         */
        stats: () => ({ searchesCut, sightingsKept: lastSeenEntity.size }),
        sight,
        // For a memory that does its own looking around with the same eyes: the raw block reader and
        // chunk columns. Nothing that decides what the bot does may use these.
        readState, columnAt,
    };
}

// Reads block state ids straight from the bot's chunk columns, reusing one position object and caching
// the last column, so a ray costs almost nothing per cell. Unloaded columns read as unknown (null). The
// cached column is dropped whenever chunks load or unload, so a reloaded chunk is never read stale.
// `dispose` removes the two listeners; without it a new pair would pile up on every dimension change.
function liveStateReader(bot, edition) {
    const local = { x: 0, y: 0, z: 0 };
    let cx = NaN, cz = NaN, column = null;
    const forget = () => { cx = NaN; cz = NaN; column = null; };
    bot.on?.('chunkColumnLoad', forget);
    bot.on?.('chunkColumnUnload', forget);
    return {
        read(x, y, z) {
            const nx = x >> 4, nz = z >> 4;
            if (nx !== cx || nz !== cz) { column = bot.world.getColumn(nx, nz) ?? null; cx = nx; cz = nz; }
            if (!column) return null;
            local.x = x & 15; local.y = y; local.z = z & 15;
            return edition.readStateId(column, local);
        },
        dispose() {
            bot.off?.('chunkColumnLoad', forget);
            bot.off?.('chunkColumnUnload', forget);
        },
    };
}
