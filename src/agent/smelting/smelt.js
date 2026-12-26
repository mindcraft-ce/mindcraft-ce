// Smelting the way a player does it: find a furnace that isn't in use, put in the items and enough fuel,
// shut it, wait, come back for what is done, top it up, and when it is all done take back what is left of
// the fuel. It stands in for the stock `smeltItem` and `clearNearestFurnace` (see install.js).
//
// What the bot knows and does goes through the same doors as every other skill: furnaces are found with
// world.js (so under fair play, only ones it has seen or remembers), it walks with the pathfinder, and
// opening a furnace goes through the reach rule. Nothing here reads the world past those.
//
// The decisions are in the pure files beside this one: what smelts into what (recipes.js) and what to burn
// (fuel.js). The window is touched only through furnace_hands.js. What the bot has left smelting where is
// kept in jobs.js, so a smelt that is stopped can be gone on with, and its own furnace isn't taken for
// someone else's.
import { Vec3 } from 'vec3';
import { SPEED, cleanName, inputsFor, isBurningLog, kindName, kindsFor, productOf } from './recipes.js';
import { LAVA, SMELT_MS, fuelPer, itemsFrom, nextFuel, planFuel } from './fuel.js';
import { furnaceHands } from './furnace_hands.js';
import { holdsOnly, leftToLoad, stillInFurnace } from './jobs.js';
import { BUCKET, lavaSource } from './lava.js';
import { GROUP_RANGE, MAX_FURNACES, MIN_SHARE, planShares, shareOut } from './shares.js';

/** A furnace the bot knows of this near is used before one it carries is placed. */
export const NEAR_RANGE = 16;
/** Then one it knows of this near, walked to: a player goes back to the furnace at their base. */
export const FAR_RANGE = 64;
/** The furnace `clearFurnace` empties is the nearest the bot knows of within this distance. */
export const CLEAR_RANGE = 32;
/** A furnace the bot carries is placed within this distance of where it stands. */
export const PLACE_RANGE = 4;
/** A furnace this close to the bot's eyes is opened from where it stands. */
const ARMS_REACH = 4;
/** One input slot holds one stack: 64 of most things, one of a piece of gear. */
const stackOf = (bot, name) => bot.registry?.itemsByName?.[name]?.stackSize ?? 64;

const keyOf = pos => `${pos.x},${pos.y},${pos.z}`;
const where = pos => `${pos.x}, ${pos.y}, ${pos.z}`;
/** A wait, as a player would say it: "about 40 seconds", "about 8 minutes". */
const about = ms => (ms < 90000 ? `about ${Math.max(10, Math.round(ms / 10000) * 10)} seconds` : `about ${Math.round(ms / 60000)} minutes`);
const plural = (count, name) => `${count} ${name}`;
const listOf = parts => parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;

/**
 * Smelting for a bot, on the given helpers. install.js hands it the real ones; tests hand it stand-ins.
 *
 * @param {object} deps
 * @param {object} deps.world - `getNearestBlocksWhere`, `getInventoryCounts` (library/world.js)
 * @param {object} deps.skills - `log`, `goToPosition`, `placeBlock`, `breakBlockAt`, `craftRecipe`,
 *   `pickupNearbyItems` (library/skills.js)
 * @param {(bot: object, pos: Vec3) => object|null} deps.blockAt - a block as the bot may know it
 * @param {(registry: object) => object} deps.editionOf - the edition seam
 * @param {object} [deps.timing] - `smeltMs` (one item), `slackMs` (added to a wait), `limitPerItemMs`,
 *   `limitExtraMs` (the whole smelt's time limit), `watchMs` (how often the bot glances while it waits),
 *   and `hands` (options for furnace_hands.js)
 * @param {(bot: object) => object|null} [deps.jobs] - the jobs store for the world the bot is in (jobs.js),
 *   or null to keep none
 * @param {(bot: object) => void} [deps.saveJobs] - writes the jobs out when they changed
 * @param {(bot: object) => {x: number, y: number, z: number}[]} [deps.knownBuckets] - furnaces the bot
 *   remembers holding an empty bucket (world memory), for filling one from a lava farm
 * @param {() => number} [deps.now]
 * @param {(ms: number) => Promise<void>} [deps.sleep]
 */
export function smeltingSkills({ world, skills, blockAt, editionOf, timing = {}, jobs = () => null,
    saveJobs = () => {}, knownBuckets = () => [], now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
    const { smeltMs = SMELT_MS, slackMs = 2000, limitPerItemMs = 12000, limitExtraMs = 30000, watchMs = 1000,
        hands: handOptions = {} } = timing;

    const countOf = (bot, name) => world.getInventoryCounts(bot)[name] ?? 0;
    const lava = lavaSource({ world, skills, blockAt, editionOf, knownBuckets, sleep,
        openFurnace: (bot, block) => reach(bot, block.position, furnaceHands(bot, { wait: sleep, ...handOptions }), block) });
    /** How long one item takes in a furnace block of this kind: half as long in a blast furnace or smoker. */
    const msFor = kind => smeltMs / (SPEED[kind] ?? 1);
    /**
     * Lava burns this long once it catches, smelting or not: when lava the bot put in at `at` burns out. It
     * smelts a hundred items whatever the block, so burns half as long in a faster one.
     */
    const lavaBurnsUntil = (at, ms = smeltMs) => at + fuelPer(LAVA) * ms;
    /** Furnace blocks as found, the faster kinds first and then the nearest (the list comes nearest first). */
    const fastestFirst = (bot, blocks) => {
        const edition = editionOf(bot.registry);
        const speed = block => SPEED[edition.furnaceOf(block)?.kind] ?? 1;
        return blocks.map((block, i) => ({ block, i })).sort((a, b) => speed(b.block) - speed(a.block) || a.i - b.i).map(({ block }) => block);
    };

    /** How many items the fuel in an open furnace's slot smelts. */
    const inFuelSlot = slots => (slots.fuel ? itemsFrom(fuelPer(slots.fuel.name), slots.fuel.count) : 0);
    /** How far the bot is from a furnace, in whole blocks. */
    const blocksTo = (bot, pos) => Math.round(Math.hypot(pos.x + 0.5 - bot.entity.position.x, pos.y + 0.5 - bot.entity.position.y, pos.z + 0.5 - bot.entity.position.z));

    /**
     * Walks within reach of a furnace, faces it and opens it: `{furnace}`, or `{problem}`. `known` is the block
     * as the bot found it, if it did. A spot the bot knows nothing of (out of view under fair play, or in a
     * chunk that isn't loaded) says nothing of what is there, so it goes and looks: only when it sees something
     * else there is the furnace `gone`.
     */
    async function reach(bot, pos, hands, known = null) {
        const center = new Vec3(pos.x + 0.5, pos.y + 0.5, pos.z + 0.5);
        const feet = bot.entity?.position;
        const eye = feet ? new Vec3(feet.x, feet.y + (bot.entity.eyeHeight ?? 1.62), feet.z) : null;
        if (!eye || eye.distanceTo(center) > ARMS_REACH) {
            await skills.goToPosition(bot, pos.x, pos.y, pos.z, 2);
            if (bot.interrupt_code) return { problem: 'I was interrupted' };
        }
        try { await bot.lookAt(center); } catch { /* the reach rule turns the bot if it has to */ }
        // Read the block where it is now: it may have been lit since it was found, or be gone. The chunk may
        // still be on its way.
        let block = blockAt(bot, pos) ?? known;
        for (let i = 0; !block && i < 10 && !bot.interrupt_code; i++) {
            await sleep(100);
            block = blockAt(bot, pos);
        }
        if (bot.interrupt_code) return { problem: 'I was interrupted' };
        if (!block) return { problem: "I couldn't get to where I can see it" };
        if (!editionOf(bot.registry).furnaceOf(block)) return { gone: true, problem: 'it is gone' };
        return hands.open(block);
    }

    /**
     * Opens a furnace to smelt `input` in, if it is free or holds only the bot's own smelt of this item. One with
     * anything else in its input or output is shut again and left alone. A job of the bot's that the furnace
     * turns out not to hold any more is ended. Gives `{furnace, kind, mine, placed, job, slots}`: `mine` is true
     * when it holds the bot's own job for this item (`job`), and `placed` when the bot put the furnace there
     * for a job. Or `{problem}`, a sentence saying why not.
     */
    async function openFree(bot, hands, pos, input, known = null) {
        const book = jobs(bot);
        const job = book?.at(pos) ?? null;
        const forget = () => { if (job) { book.end(pos); saveJobs(bot); } };
        const opened = await reach(bot, pos, hands, known);
        const kind = editionOf(bot.registry).furnaceOf(blockAt(bot, pos) ?? known)?.kind ?? job?.kind ?? 'furnace';
        const name = `${kindName(kind)} at ${where(pos)}`;
        if (opened.gone) {
            forget();
            return { problem: `The ${name} is gone${stillInFurnace(job) > 0 ? `, and the ${job.input} I had in it` : ''}.` };
        }
        if (!opened.furnace) return { problem: bot.interrupt_code ? 'I was interrupted.' : `I couldn't use the ${name}: ${opened.problem}.` };
        const slots = opened.furnace.slots();
        const own = holdsOnly(job, slots);
        const mine = own && job.input === input;
        if ((slots.input || slots.output) && !mine) {
            opened.furnace.close();
            if (own) return { problem: `The ${name} is smelting my ${job.input}, so I left it to that.` };
            forget();
            const inside = [slots.input, slots.output].filter(Boolean).map(stack => plural(stack.count, stack.name));
            return { problem: `The ${name} is in use (${listOf(inside)} in it), so I left it alone.` };
        }
        // An old job of the bot's, and the furnace empty: someone took it all, or it was cleared.
        if (!mine) forget();
        return { furnace: opened.furnace, kind, mine, placed: job?.placed ?? false, job: mine ? job : null, slots };
    }

    /**
     * Picks a furnace the bot placed back up, when it has a pickaxe to do it with (a furnace mined by hand drops
     * nothing). Gives what it did, in a sentence. Interrupted, it gives null and keeps a job for the empty
     * furnace, so that `collectFurnace` still picks it up.
     */
    async function takeUp(bot, { at, kind, input, product }) {
        const book = jobs(bot);
        const name = kindName(kind);
        const pickaxe = Object.keys(world.getInventoryCounts(bot)).some(item => item.endsWith('_pickaxe'));
        let back = false;
        if (pickaxe && !bot.interrupt_code) {
            try {
                back = await skills.breakBlockAt(bot, at.x, at.y, at.z);
                if (back) await skills.pickupNearbyItems(bot);
            } catch (error) { console.warn('[smelting] Picking the furnace back up:', error?.message ?? error); }
        }
        book?.end(at);
        const stopped = !back && bot.interrupt_code;
        if (stopped) book?.start(at, { kind, input, product, total: 0, placed: true });
        saveJobs(bot);
        if (stopped) return null;
        return back ? `I picked my ${name} back up.`
            : pickaxe ? `I left my ${name} at ${where(at)}.` : `I left my ${name} at ${where(at)}: it takes a pickaxe to pick it back up.`;
    }

    /** The furnaces the bot knows of within `range`, nearest first. */
    function knownFurnaces(bot, range, kinds = ['furnace']) {
        const edition = editionOf(bot.registry);
        return world.getNearestBlocksWhere(bot, block => kinds.includes(edition.furnaceOf(block)?.kind), range, 8) ?? [];
    }

    /**
     * Places a furnace block the bot carries (`kind`: a furnace, blast furnace or smoker) next to it: on a cell
     * it knows is empty, with a full block under it, not where the bot itself stands. Gives where, or null. A
     * job is started in it at once, so that however the smelt ends, the bot knows the furnace is its own.
     */
    async function placeFurnace(bot, { kind, input, product }) {
        const feet = bot.entity.position.floored();
        const edition = editionOf(bot.registry);
        const cells = (world.getNearestBlocksWhere(bot, block => block?.name === 'air' || block?.name === 'cave_air', PLACE_RANGE, 64) ?? [])
            .map(block => block.position)
            .filter(p => !(p.x === feet.x && p.z === feet.z && (p.y === feet.y || p.y === feet.y + 1)))
            .filter(p => Math.abs(p.y - feet.y) <= 1)
            .filter(p => blockAt(bot, p.offset(0, -1, 0))?.boundingBox === 'block');
        for (const cell of cells.slice(0, 3)) {
            if (bot.interrupt_code) return null;
            let placed = false;
            try { placed = await skills.placeBlock(bot, kind, cell.x, cell.y, cell.z); }
            catch (error) { console.warn(`[smelting] Placing a ${kindName(kind)}:`, error?.message ?? error); }
            // Put down is put down, even where the bot can't see it: a furnace it lost sight of is still its own.
            const now = blockAt(bot, cell);
            if (edition.furnaceOf(now)?.kind === kind || (placed && !now)) {
                jobs(bot)?.start(cell, { kind, input, product, total: 0, placed: true });
                saveJobs(bot);
                return cell;
            }
        }
        return null;
    }

    /**
     * A furnace to smelt `input` in, opened: first one where the bot left some of it smelting (its own job),
     * then one it knows of nearby that is free, else its own, placed, else one farther off. Among those near,
     * and among those it carries, a blast furnace (for ores) or a smoker (for food) comes before a furnace:
     * they smelt twice as fast. A furnace with anything in its input or output is someone else's work and is
     * left alone, unless what is in it is only what the bot put there itself.
     *
     * With none of the item in its bag (`have`), only the bot's own jobs are of use. With no fuel in its bag
     * (`hasFuel`), only a furnace near that has fuel in it is, and it places none.
     *
     * Gives what openFree gives and `at`, `notes` (what it said of the ones it passed over) and `tried` (their
     * keys, and this one's), or `{problem}`.
     */
    async function freeFurnace(bot, hands, { input, product, have, hasFuel }) {
        const kinds = kindsFor(input);
        const tried = new Set();
        const notes = [];
        const attempt = async (pos, known = null) => {
            tried.add(keyOf(pos));
            const got = await openFree(bot, hands, pos, input, known);
            if (!got.furnace) {
                if (!bot.interrupt_code) notes.push(got.problem);
                return null;
            }
            if (!hasFuel && !got.mine && inFuelSlot(got.slots) === 0) { got.furnace.close(); return null; }
            return { ...got, at: new Vec3(pos.x, pos.y, pos.z), notes, tried };
        };
        const failed = why => ({ problem: bot.interrupt_code ? 'I was interrupted.' : [...notes, why].filter(Boolean).join(' ') });
        // A smelt of this item left in a furnace is gone on with first: the bot's things are in it.
        for (const job of jobs(bot)?.list({ from: bot.entity.position, input, maxDistance: FAR_RANGE }) ?? []) {
            if (bot.interrupt_code) return failed();
            const got = await attempt(new Vec3(job.x, job.y, job.z));
            if (got) return got;
        }
        if (have === 0) return failed(`I have no ${input} to smelt.`);
        const known = async range => {
            for (const block of fastestFirst(bot, knownFurnaces(bot, range, kinds)).filter(block => !tried.has(keyOf(block.position)))) {
                if (bot.interrupt_code) return null;
                const got = await attempt(block.position, block);
                if (got) return got;
            }
            return null;
        };
        const near = await known(NEAR_RANGE);
        if (near) return near;
        if (!hasFuel) return failed(noFuelFor(input));
        // Its own, the fastest kind it carries.
        const carried = kinds.find(kind => countOf(bot, kind) > 0);
        if (carried && !bot.interrupt_code) {
            const mine = { kind: carried, input, product };
            const spot = await placeFurnace(bot, mine);
            if (!spot) notes.push(`I found no spot I could see to place my ${kindName(carried)}.`);
            else {
                notes.push(`I placed my ${kindName(carried)} at ${where(spot)}.`);
                const got = await attempt(spot);
                if (got) return { ...got, placed: true };
                notes.push(await takeUp(bot, { ...mine, at: spot }));
            }
        }
        const far = await known(FAR_RANGE);
        if (far) return far;
        // Worded so fair play adds its note that "none known" isn't "none there".
        return failed(notes.length > 0 ? null : `There is no furnace nearby that I know of within ${FAR_RANGE} blocks, and I carry none.`);
    }

    /** Why nothing can be smelted without fuel, and for logs, how some of them can be it. */
    const noFuelFor = input => `I have no fuel to smelt ${input}, and no free furnace near has any: coal, charcoal, planks and logs burn, and lava from a cauldron.`
        + (isBurningLog(input) ? ' Smelt fewer than all my logs, and the rest can be the fuel.' : '');

    /**
     * One visit to an open furnace: take out what is done, then add fuel and up to `more` of the input,
     * as much as one stack and the bot's bag allow. Fuel goes in first: a furnace with input in it starts
     * burning fuel the moment it goes in, and the slot would then show less than was put.
     *
     * An empty bucket in the fuel slot (lava leaves it there when it catches) is taken out first: it blocks
     * the slot. Lava the bot put in burns on for a fixed time after it catches, and the slot no longer shows
     * it, so `lavaUntil` (when it burns out) counts towards what the fuel covers. With `lavaFirst` a lava
     * bucket is the first fuel to go in (it came from a lava farm).
     *
     * With no room in the bag for all that is done, the rest stays in the output: `full`, once what went in has
     * made room and it has tried again.
     *
     * Gives what it did: `{meddled}` when something of someone else's is in it now (nothing is touched
     * then), else `took` (output taken), `inputAtLook` (input there before), `movedIn`, `fuelMoved` (by
     * name), `inFurnace` (input now), `covered` (how many items the fuel will smelt; `ms` is how long one
     * item takes in this furnace, for the lava still burning), `buckets` (empty
     * buckets taken out), `lavaAt` (when lava went in, or null), `outputLeft` (output still in it) and
     * `refused` (the furnace took none of the input the bot put to it). `stack` is how many of the input the slot
     * holds.
     */
    async function tend(furnace, { input, product, more, bag, stack, lavaFirst = false, lavaUntil = 0, ms = smeltMs }) {
        const slots = furnace.slots();
        if ((slots.input && slots.input.name !== input) || (slots.output && slots.output.name !== product)) return { meddled: true };
        let took = slots.output ? (await furnace.take('output'))?.count ?? 0 : 0;
        const buckets = slots.fuel?.name === BUCKET ? (await furnace.take('fuel'))?.count ?? 0 : 0;
        const inputAtLook = slots.input?.count ?? 0;
        const toLoad = Math.max(0, Math.min(stack - inputAtLook, more, bag[input] ?? 0));
        const fuel = furnace.slots().fuel;
        const fuelMoved = {};
        const burning = Math.floor(Math.max(0, lavaUntil - now()) / ms);
        let covered = (fuel ? itemsFrom(fuelPer(fuel.name), fuel.count) : 0) + burning;
        let lavaAt = null;
        if (inputAtLook + toLoad > covered) {
            const add = nextFuel(bag, inputAtLook + toLoad - covered, fuel, { input, product, lavaFirst });
            if (add) {
                const moved = await furnace.put('fuel', add.name, add.units);
                bag[add.name] = (bag[add.name] ?? 0) - moved;
                if (moved > 0) fuelMoved[add.name] = moved;
                if (moved > 0 && add.name === LAVA) lavaAt = now();
                covered += itemsFrom(fuelPer(add.name), moved);
            }
        }
        const movedIn = toLoad > 0 ? await furnace.put('input', input, toLoad) : 0;
        bag[input] = (bag[input] ?? 0) - movedIn;
        const cutShort = took < (slots.output?.count ?? 0);
        if (cutShort) took += (await furnace.take('output'))?.count ?? 0;
        const outputLeft = furnace.slots().output?.count ?? 0;
        const full = cutShort && outputLeft > 0 && furnace.room(product) === 0;
        return { meddled: false, took, full, outputLeft, buckets, inputAtLook, movedIn, refused: toLoad > 0 && movedIn === 0, fuelMoved,
            inFurnace: inputAtLook + movedIn, covered, lavaAt };
    }

    /**
     * The fuel a visit put in that stays the bot's to take back: all of it but lava, which catches at once
     * and is spent (its empty bucket is taken out on a later visit).
     */
    const keptFuel = moved => Object.fromEntries(Object.entries(moved).filter(([name]) => name !== LAVA));

    /** When a furnace holding `inFurnace` items, with fuel for `covered` of them, will be done or out. */
    const readyAfter = (inFurnace, covered, ms = smeltMs) => now() + Math.min(inFurnace, covered) * ms;

    /**
     * The start of a smelt, and of a load: what the item makes, the furnace, opened, how many to smelt
     * (counting any of its own left in a furnace from a smelt that was stopped), and the fuel for them (logs
     * made into planks first), with a job started in it. A `load` plans the fuel for one stack: that is what
     * goes in now. Says why and gives null when it can't start.
     */
    async function begin(bot, itemName, num, { load = false } = {}) {
        const say = text => skills.log(bot, text);
        const input = cleanName(itemName);
        const product = productOf(input);
        if (!product) {
            const from = inputsFor(input);
            say(from.length > 0
                ? `${input} isn't smelted, it is made: smelt ${listOf(from)} to get it.`
                : `I don't know a furnace recipe for ${input ?? itemName}. Raw ores, sand, cobblestone, logs and raw food smelt, for example.`);
            return null;
        }
        const wanted = Number.isFinite(num) && num >= 1 ? Math.floor(num) : 1;
        const atOnce = load ? stackOf(bot, input) : Infinity;
        const notes = [];
        const book = jobs(bot);

        // What to smelt. Some may be in a furnace already, from a smelt that was stopped: those count, and
        // their fuel is in there with them. A smelt shared between furnaces leaves some in each: those in the
        // row around the nearest all count.
        let inventory = world.getInventoryCounts(bot);
        const have = inventory[input] ?? 0;
        const lefts = book?.list({ from: bot.entity.position, input, maxDistance: FAR_RANGE }) ?? [];
        const left = lefts[0] ?? null;
        const group = left ? lefts.filter(job => Math.hypot(job.x - left.x, job.y - left.y, job.z - left.z) <= GROUP_RANGE) : [];
        const believed = group.reduce((n, job) => n + stillInFurnace(job), 0);
        if (have + believed === 0) {
            const far = book?.list({ from: bot.entity.position, input }).find(job => stillInFurnace(job) > 0);
            say(`I have no ${input} to smelt${far ? ` here. I left some in the ${kindName(far.kind)} at ${where(far)}, ${blocksTo(bot, far)} blocks away` : ''}.`);
            return null;
        }
        // A lava farm near: a bucket of its lava is the first fuel.
        const lavaFarm = Math.min(wanted, have + believed, atOnce) > believed ? await lava.fill(bot) : { farm: false };
        if (lavaFarm.note) notes.push(lavaFarm.note);
        if (bot.interrupt_code) return null;
        const lavaFirst = lavaFarm.farm;
        if (lavaFarm.farm) inventory = world.getInventoryCounts(bot);

        // A furnace: the one with its own smelt in it, or one that is free. Fuel already in it counts, so how
        // far the fuel goes is known only once it is open.
        const hands = furnaceHands(bot, { wait: sleep, ...handOptions });
        const hasFuel = planFuel(inventory, 1, { input, product, lavaFirst, keep: Math.min(wanted, have) }).covers > 0;
        const site = await freeFurnace(bot, hands, { input, product, have, hasFuel });
        if (!site.furnace) { say([...notes, site.problem].join(' ')); return null; }
        notes.push(...site.notes);
        const { kind, at, placed } = site;
        let furnace = site.furnace;
        const name = `${kindName(kind)} at ${where(at)}`;
        const ms = msFor(kind);
        /** Leaves it at that: shuts the furnace, picks it up if the bot placed it, and says why. */
        const giveUp = async why => {
            furnace?.close();
            if (placed) why = [why, await takeUp(bot, { at, kind, input, product })].filter(Boolean).join(' ');
            else { book?.end(at); saveJobs(bot); }
            say([...notes, why].join(' '));
            return null;
        };

        // What of its own is in this furnace already, counted from the slots, not from belief. The other
        // furnaces of the row that hold some of it of the bot's own are gone on with too (see smeltItem), unless
        // this search just found them not free.
        const preloaded = site.mine ? (site.slots.input?.count ?? 0) + (site.slots.output?.count ?? 0) : 0;
        const owned = group.filter(job => !site.tried.has(keyOf(job)));
        const inside = preloaded + owned.reduce((n, job) => n + stillInFurnace(job), 0);
        if (have + inside === 0) return giveUp(`The ${input} I had left in the ${name} is gone, and I carry none.`);
        let target = Math.min(wanted, have + inside);
        if (target < wanted) {
            const holding = [...(preloaded > 0 ? [name] : []), ...owned.filter(job => stillInFurnace(job) > 0).map(job => `${kindName(job.kind)} at ${where(job)}`)];
            const leftIn = holding.length > 1 ? `${holding.length} furnaces near ${where(at)}` : `the ${holding[0]}`;
            notes.push(`I had only ${plural(have + inside, input)}${inside ? `, counting ${inside} left in ${leftIn}` : ''}.`);
        }
        if (preloaded > 0) notes.push(`I went on with the ${input} I had left in the ${name}.`);

        // The fuel: what the furnace has beyond what is in it already, then what the bot carries. All that is
        // still to be smelted is kept from burning, though a load puts in only a stack of it now.
        const need = Math.max(0, Math.min(target, atOnce) - inside);
        const lavaUntil = site.job?.lavaUntil ?? 0;
        const burning = Math.floor(Math.max(0, lavaUntil - now()) / ms);
        const spare = Math.max(0, inFuelSlot(site.slots) + burning - (site.slots.input?.count ?? 0));
        const toFuel = Math.max(0, need - spare);
        const keep = Math.max(0, target - inside);
        let plan = planFuel(inventory, toFuel, { input, product, lavaFirst, keep });
        if (plan.crafts.length > 0) {
            // Planks are made in the bot's own window, so the furnace is shut for it, and opened again after.
            furnace.close();
            furnace = null;
            for (const craft of plan.crafts) {
                if (bot.interrupt_code) return null;
                let made = false;
                try { made = await skills.craftRecipe(bot, craft.planks, craft.times); }
                catch (error) { console.warn('[smelting] Making planks for fuel:', error?.message ?? error); }
                if (made) notes.push(`I made ${plural(craft.times, craft.log)} into ${craft.planks} for fuel.`);
            }
            inventory = world.getInventoryCounts(bot);
            plan = planFuel(inventory, toFuel, { input, product, craftPlanks: false, lavaFirst, keep });
            const again = await openFree(bot, hands, at, input);
            if (bot.interrupt_code) { again.furnace?.close(); return null; }
            if (!again.furnace) {
                notes.push(again.problem, placed ? await takeUp(bot, { at, kind, input, product }) : null);
                say(notes.filter(Boolean).join(' '));
                return null;
            }
            furnace = again.furnace;
        }
        if (plan.covers < toFuel) {
            target = inside + spare + plan.covers;
            if (target === 0) return giveUp(noFuelFor(input));
            notes.push(`I had fuel for only ${target}.`);
        }

        book?.start(at, { kind, input, product, total: target, placed });
        saveJobs(bot);
        // The fuel of its own in this furnace is what an earlier smelt put in (if this is its job). Only as
        // much as is its own is ever taken back.
        return { say, input, product, wanted, notes, book, target, fromBag: Math.max(0, target - inside), owned, tried: site.tried, hands, furnace,
            at, kind, preloaded, placed, fuelBefore: { ...(site.job?.fuelPut ?? {}) }, lavaFirst, lavaUntil };
    }

    /**
     * Other furnace blocks to share a big smelt with: the ones the bot knows of near the first, of the kinds
     * that smelt this item, fastest first, then the ones it carries, which are placed when their turn comes
     * (only with a pickaxe to pick them back up after: a furnace mined by hand drops nothing). One that holds
     * a smelt of the bot's own of something else is left to that. Whether each is free is seen when it is
     * opened, and those already looked into (`skip`, their keys) aren't asked again. Up to MAX_FURNACES in all,
     * counting the first.
     */
    function helpersFor(bot, first, input, { skip }) {
        const kinds = kindsFor(input);
        const book = jobs(bot);
        const edition = editionOf(bot.registry);
        const room = MAX_FURNACES - 1;
        const near = fastestFirst(bot, knownFurnaces(bot, NEAR_RANGE + GROUP_RANGE, kinds))
            .filter(block => keyOf(block.position) !== keyOf(first.at) && !skip.has(keyOf(block.position)) && block.position.distanceTo(first.at) <= GROUP_RANGE)
            .filter(block => { const job = book?.at(block.position); return !job || job.input === input; })
            .slice(0, room)
            .map(block => ({ at: block.position.clone?.() ?? block.position, kind: edition.furnaceOf(block)?.kind ?? 'furnace' }));
        const pickaxe = Object.keys(world.getInventoryCounts(bot)).some(name => name.endsWith('_pickaxe'));
        const carried = [];
        if (pickaxe) for (const kind of kinds) for (let i = 0; i < countOf(bot, kind); i++) carried.push({ at: null, kind, carried: true });
        return [...near, ...carried].slice(0, room);
    }

    /**
     * A furnace taking part in a smelt, and how it is getting on: where and what it is, its share, what of
     * its own was in it already, what went in, what fuel of the bot's is in it, when to look in next, and
     * why it is done with (`reason`), once it is.
     */
    function siteOf({ at, kind, placed = false, share, preloaded = 0, furnace = null, fuelPut = {}, lavaUntil = 0, fresh = true, carried = false }) {
        const ms = msFor(kind);
        return { at, kind, name: kindName(kind), ms, placed, share, preloaded, furnace, fuelPut: { ...fuelPut }, fuelNow: {}, returned: {},
            lavaUntil, fresh, carried, loaded: 0, took: 0, lastInput: 0, stalls: 0, looks: 0, nextAt: now(), deadline: Infinity,
            reason: null, problem: null, stays: [], finished: false };
    }
    const setDeadline = site => { site.deadline = now() + site.share * limitPerItemMs * (site.ms / smeltMs) + limitExtraMs; };

    /**
     * Gets a furnace that is to share a smelt ready: places it if the bot carries it, opens it, and checks it
     * is free (or holds only the bot's own smelt of this item), as for the first. Starts its job. Gives true,
     * or false with the reason why it can't take part in `site.reason` (and a note in `notes`).
     */
    async function joinSite(bot, hands, site, { input, product, notes }) {
        const book = jobs(bot);
        const own = { kind: site.kind, input, product };
        const { carried } = site;
        if (carried) {
            const spot = await placeFurnace(bot, own);
            if (!spot) { site.reason = 'skipped'; return false; }
            site.at = spot;
            site.placed = true;
            site.carried = false;
            notes.push(`I placed my ${site.name} at ${where(spot)}.`);
        }
        const got = await openFree(bot, hands, site.at, input);
        if (!got.furnace) {
            site.reason = bot.interrupt_code ? 'interrupted' : 'skipped';
            if (!bot.interrupt_code) notes.push(got.problem);
            if (carried) notes.push(await takeUp(bot, { ...own, at: site.at }));
            return false;
        }
        site.furnace = got.furnace;
        site.preloaded = got.mine ? (got.slots.input?.count ?? 0) + (got.slots.output?.count ?? 0) : 0;
        site.share += site.preloaded;
        if (got.job) { site.fuelPut = { ...got.job.fuelPut }; site.lavaUntil = got.job.lavaUntil ?? 0; }
        site.placed ||= got.placed;
        book?.start(site.at, { kind: site.kind, input, product, total: site.share, placed: site.placed });
        site.fresh = false;
        setDeadline(site);
        return true;
    }

    /**
     * A share that a furnace couldn't take goes to the others still at work, in proportion to their speed,
     * so the smelt still gets through all of it. Their jobs are told.
     */
    function reassign(bot, sites, count) {
        const open = sites.filter(site => !site.reason);
        if (!(count > 0) || open.length === 0) return count;
        const extra = shareOut(count, open.map(site => SPEED[site.kind] ?? 1));
        open.forEach((site, i) => {
            site.share += extra[i];
            if (!site.fresh) { jobs(bot)?.note(site.at, { total: site.share - site.took }); setDeadline(site); }
        });
        return 0;
    }

    /**
     * The furnaces a smelt (or a load) uses, the first one first: the furnaces of the row that hold some of
     * this item of the bot's own always come along, and when what goes in from the bag is worth it, the other
     * free ones near and those it carries take shares, as the fuel allows (shares.js). `now` caps how many of
     * each share go in at once, for a load. Sets each one's share.
     */
    function sitesFor(bot, start, first, { now: atOnce = Infinity } = {}) {
        const { input, product, book } = start;
        const owned = start.owned.map(job => ({ at: new Vec3(job.x, job.y, job.z), kind: job.kind ?? 'furnace' }));
        const others = start.fromBag >= 2 * MIN_SHARE ? helpersFor(bot, start, input, { skip: new Set([...start.tried, ...owned.map(o => keyOf(o.at))]) }) : [];
        const helpers = [...owned, ...others];
        const shares = start.fromBag >= 2 * MIN_SHARE && helpers.length
            ? planShares(start.fromBag, [start.kind, ...helpers.map(h => h.kind)], world.getInventoryCounts(bot), { input, product, lavaFirst: start.lavaFirst, now: atOnce })
            : [start.fromBag];
        first.share = start.preloaded + shares[0];
        book?.note(first.at, { total: first.share });
        const sites = [first];
        helpers.forEach((helper, i) => {
            const share = shares[i + 1] ?? 0;
            // One of the row's own with nothing new for it still comes along, to go on with what is in it.
            if (share > 0 || i < owned.length) sites.push(siteOf({ ...helper, share }));
        });
        return sites;
    }

    /**
     * Waits, windows shut, until `until`, glancing at the furnaces at work. Gives 'interrupted', the furnace
     * that went out (a lit furnace glows; when its fuel is spent the glow stops), or null when the time is up.
     */
    async function waitFor(bot, sites, until) {
        const edition = editionOf(bot.registry);
        const sawLit = new Set();
        while (now() < until) {
            if (bot.interrupt_code) return 'interrupted';
            await sleep(Math.max(1, Math.min(watchMs, until - now())));
            if (bot.interrupt_code) return 'interrupted';
            for (const site of sites) {
                if (!site.at || site.fresh) continue;
                const seen = edition.furnaceOf(blockAt(bot, site.at));
                if (seen?.lit) sawLit.add(site);
                else if (seen && sawLit.has(site)) return site;
            }
        }
        return null;
    }

    /**
     * Smelts `num` of an item. A big smelt is shared between the free furnaces near the first (and ones the
     * bot carries), each loaded with its share and the fuel for it, and each looked in on when its share
     * should be done or its fuel is nearly spent. Says what happened in the bot's output, as the
     * stock skills do.
     * @returns {Promise<boolean>} true when all of them were smelted
     */
    async function smeltItem(bot, itemName, num = 1) {
        const start = await begin(bot, itemName, num);
        if (!start) return false;
        const { say, input, product, wanted, notes, book, hands } = start;
        // Standing still beside a furnace for minutes isn't being stuck.
        bot.modes?.pause?.('unstuck');
        const lavaFirst = start.lavaFirst;

        const first = siteOf({ at: start.at, kind: start.kind, placed: start.placed, share: start.target, preloaded: start.preloaded,
            furnace: start.furnace, fuelPut: start.fuelBefore, lavaUntil: start.lavaUntil, fresh: false });
        // A big smelt is shared with the furnaces near this one, when there are any and the fuel covers it.
        const sites = sitesFor(bot, start, first);
        setDeadline(first);
        const active = () => sites.filter(site => !site.reason);

        /**
         * Puts a furnace's things back in the bag when it is done with, and shuts it. What the bag has no room
         * for, or it was stopped before it took, stays in it (`site.stays`), and so does the job, for collectFurnace to come back for.
         */
        const finish = async site => {
            if (site.finished) return;
            site.finished = true;
            const keepsJob = ['interrupted', 'lost', 'full'].includes(site.reason);
            const { furnace } = site;
            if (furnace && !keepsJob && site.reason !== 'meddled') {
                if (furnace.slots().input?.name === input) book?.note(site.at, { collected: (await furnace.take('input'))?.count ?? 0 });
                // One more may have been done since it was last looked at.
                if (site.took < site.share && furnace.slots().output?.name === product) {
                    const last = (await furnace.take('output'))?.count ?? 0;
                    site.took += last;
                    book?.note(site.at, { collected: last });
                }
                const { fuel } = furnace.slots();
                if (fuel && site.fuelPut[fuel.name] > 0) {
                    const back = await furnace.takeSome('fuel', site.fuelPut[fuel.name]);
                    site.returned[fuel.name] = back;
                    book?.note(site.at, { fuelPut: { [fuel.name]: -back } });
                }
                // The bucket its lava left.
                else if (fuel?.name === BUCKET && (site.fuelNow[LAVA] > 0 || site.lavaUntil > 0)) await furnace.take('fuel');
                const slots = furnace.slots();
                const mine = [slots.input?.name === input && slots.input, site.took < site.share && slots.output?.name === product && slots.output,
                    slots.fuel && site.fuelPut[slots.fuel.name] > (site.returned[slots.fuel.name] ?? 0) && slots.fuel];
                site.stays = mine.filter(stack => stack && (bot.interrupt_code || furnace.room(stack.name) === 0));
            }
            if (furnace) { furnace.close(); site.furnace = null; }
            // Stopped before anything of its own went in, there is nothing to come back for.
            const job = site.at && book?.at(site.at);
            const nothingIn = site.reason === 'interrupted' && job && !job.placed && stillInFurnace(job) === 0 && Object.keys(job.fuelPut).length === 0;
            if (nothingIn || (!keepsJob && site.stays.length === 0 && site.reason !== 'skipped')) book?.end(site.at);
            saveJobs(bot);
        };

        /** One look into a furnace: take out what is done, top it up, and decide when to look again. */
        const visit = async site => {
            if (site.fresh) {
                if (!(await joinSite(bot, hands, site, { input, product, notes }))) { reassign(bot, sites, site.share); return; }
            } else if (!site.furnace) {
                const opened = await reach(bot, site.at, hands);
                if (!opened.furnace) { site.reason = opened.gone ? 'gone' : bot.interrupt_code ? 'interrupted' : 'lost'; site.problem = opened.problem; return; }
                site.furnace = opened.furnace;
            }
            const v = await tend(site.furnace, { input, product, more: site.share - site.preloaded - site.loaded, bag: world.getInventoryCounts(bot),
                stack: stackOf(bot, input), lavaFirst, lavaUntil: site.lavaUntil, ms: site.ms });
            if (v.meddled) { site.reason = 'meddled'; return; }
            const { took, inputAtLook, movedIn, fuelMoved, inFurnace, covered } = v;
            site.loaded += movedIn;
            site.took += took;
            for (const [name, count] of Object.entries(keptFuel(fuelMoved))) site.fuelPut[name] = (site.fuelPut[name] ?? 0) + count;
            for (const [name, count] of Object.entries(fuelMoved)) site.fuelNow[name] = (site.fuelNow[name] ?? 0) + count;
            if (v.lavaAt !== null) site.lavaUntil = lavaBurnsUntil(v.lavaAt, site.ms);
            book?.note(site.at, { loaded: movedIn, collected: took, fuelPut: keptFuel(fuelMoved), readyAt: readyAfter(inFurnace, covered, site.ms), lavaUntil: site.lavaUntil });
            if (v.full && inFurnace === 0) book?.toldReady(site.at); // it says so itself
            saveJobs(bot);
            const progressed = took > 0 || inputAtLook < site.lastInput;
            site.stalls = site.looks > 0 && !progressed ? site.stalls + 1 : 0;
            site.looks++;
            if (site.took >= site.share) site.reason = 'done';
            else if (v.full) site.reason = 'full';
            else if (bot.interrupt_code) site.reason = 'interrupted';
            else if (site.stalls >= 2) site.reason = 'stalled';
            else if (now() >= site.deadline) site.reason = 'timeout';
            // Nothing left in it, and not all of them came out: some went another way, or never went in.
            else if (inFurnace === 0 && v.outputLeft === 0) site.reason = v.refused ? 'refused' : site.preloaded + site.loaded > site.took ? 'taken' : 'short';
            else if (covered === 0 && !editionOf(bot.registry).furnaceOf(blockAt(bot, site.at))?.lit) site.reason = 'no_fuel';
            site.lastInput = inFurnace;
            if (site.reason) return;

            // Shut it, and look in again when the load is done, or when its fuel is nearly spent.
            site.furnace.close();
            site.furnace = null;
            const items = Math.min(inFurnace, covered);
            let waitMs = covered >= inFurnace ? items * site.ms + slackMs
                : covered > 0 ? Math.max(3000, items * site.ms - 4000) : site.ms;
            waitMs = Math.max(1000, Math.min(waitMs, site.deadline - now() + slackMs));
            site.nextAt = now() + waitMs;
        };

        try {
            while (active().length > 0) {
                if (bot.interrupt_code) { for (const site of active()) site.reason = 'interrupted'; break; }
                const next = active().reduce((a, b) => (b.nextAt < a.nextAt ? b : a));
                if (next.nextAt > now()) {
                    for (const site of sites) if (site.furnace) { site.furnace.close(); site.furnace = null; }
                    const woke = await waitFor(bot, active(), next.nextAt);
                    if (woke === 'interrupted') { for (const site of active()) site.reason = 'interrupted'; break; }
                    if (woke) woke.nextAt = now();
                    continue;
                }
                await visit(next);
                if (next.reason) await finish(next);
            }
            for (const site of sites) await finish(site);
            // What came out of the furnaces, not what the bag gained: the bot may have eaten some meanwhile.
            const smelted = sites.reduce((n, site) => n + site.took, 0);
            // The furnaces that took part: opened, and not left for being in use.
            const used = sites.filter(site => !site.fresh && site.reason !== 'skipped');

            // What burned, across the furnaces: what went in, less what came back.
            const burnedBy = {};
            for (const site of sites) for (const [name, put] of Object.entries(site.fuelNow)) {
                burnedBy[name] = (burnedBy[name] ?? 0) + put - Math.min(put, site.returned[name] ?? 0);
            }
            const burned = Object.entries(burnedBy).filter(([, count]) => count > 0).map(([name, count]) => plural(count, name));
            const places = listOf(used.map(site => `the ${site.name} at ${where(site.at)}`));
            const did = smelted > 0
                ? `I smelted ${plural(smelted, input)} into ${product} in ${places}${burned.length ? `, burning ${listOf(burned)}` : ''}.`
                : `I smelted nothing in ${places}.`;
            const whyOf = site => ({
                done: null,
                short: `I had no more ${input} to put in.`,
                taken: `${plural(site.preloaded + site.loaded - site.took, product)} had gone from the ${site.name} at ${where(site.at)} before I took them: a hopper or someone else has them.`,
                refused: `The ${site.name} at ${where(site.at)} didn't take the ${input}.`,
                full: `My bag is full, so I left the rest in the ${site.name} at ${where(site.at)}. Once I have room, !smeltItem goes on with it, and !collectFurnace takes out what is done.`,
                meddled: `Someone else put something in the ${site.name}${used.length > 1 ? ` at ${where(site.at)}` : ''}, so I stopped and left their things in it.`,
                stalled: `The ${site.name}${used.length > 1 ? ` at ${where(site.at)}` : ''} stopped making anything, so I took my things back out.`,
                timeout: 'It took far longer than it should, so I took my things back out.',
                no_fuel: 'I ran out of fuel, so I took the rest back out.',
                gone: `The ${site.name} at ${where(site.at)} is gone.`,
                lost: `I couldn't get back into the ${site.name}${used.length > 1 ? ` at ${where(site.at)}` : ''}: ${site.problem}. My ${input} is still in it; !smeltItem goes on with it.`,
                interrupted: `I was interrupted. The ${site.name} at ${where(site.at)} still has ${input} of mine in it and goes on smelting; ` +
                    '!smeltItem goes on with it.',
            })[site.reason] ?? null;
            const staysOf = site => (site.stays.length === 0 ? null
                : `My bag is full, so ${listOf(site.stays.map(stack => plural(stack.count, stack.name)))} of mine stayed in the ${site.name} at ${where(site.at)}. !collectFurnace takes it out once I have room.`);
            const whys = [...new Set(used.flatMap(site => [whyOf(site), staysOf(site)]).filter(Boolean))];

            // A furnace placed for this smelt goes back in the bag, if nothing is left in it.
            for (const site of used) {
                if (!site.placed || site.stays.length > 0 || ['interrupted', 'lost', 'gone', 'full'].includes(site.reason)) continue;
                notes.push(site.reason === 'meddled' ? `I left my ${site.name} at ${where(site.at)}.`
                    : await takeUp(bot, { at: site.at, kind: site.kind, input, product }));
            }
            say([did, ...whys, ...notes].filter(Boolean).join(' '));
            return smelted >= wanted;
        } finally {
            for (const site of sites) if (site.furnace) site.furnace.close();
        }
    }

    /**
     * Loads a furnace and leaves it, as a player does with a long smelt: puts in up to a stack of the item
     * and the fuel for it, shuts it, and says when it will be done. A big load is shared between the free
     * furnaces near the first, as smeltItem shares a smelt, each with a job of its own. The jobs remember the
     * rest of `num`, and `collectFurnace` takes out what is done and puts in more.
     * @returns {Promise<boolean>} true when something went in
     */
    async function loadFurnace(bot, itemName, num = 1) {
        const start = await begin(bot, itemName, num, { load: true });
        if (!start) return false;
        const { say, input, product, notes, book, hands } = start;
        const first = siteOf({ at: start.at, kind: start.kind, placed: start.placed, share: start.target, preloaded: start.preloaded,
            furnace: start.furnace, lavaUntil: start.lavaUntil, fresh: false });
        const sites = sitesFor(bot, start, first, { now: stackOf(bot, input) });
        const lines = [];
        let loadedAny = false;
        try {
            for (const site of sites) {
                if (bot.interrupt_code) break;
                if (site.fresh && !(await joinSite(bot, hands, site, { input, product, notes }))) {
                    // Its share goes to the first furnace's job, to go in when it is collected.
                    if (first.reason !== 'meddled') { first.share += site.share; book?.note(first.at, { total: first.share - first.took }); }
                    continue;
                }
                const v = await tend(site.furnace, { input, product, more: site.share - site.preloaded, bag: world.getInventoryCounts(bot),
                    stack: stackOf(bot, input), lavaFirst: start.lavaFirst, lavaUntil: site.lavaUntil, ms: site.ms });
                site.furnace.close();
                site.furnace = null;
                if (v.meddled) {
                    site.reason = 'meddled';
                    book?.end(site.at);
                    saveJobs(bot);
                    lines.push(`Someone else's things went into the ${site.name} at ${where(site.at)}, so I left it.${site.placed ? ` It is my own ${site.name}.` : ''}`);
                    continue;
                }
                const { took, movedIn, fuelMoved, inFurnace, covered } = v;
                site.took += took;
                const unfueled = Math.max(0, inFurnace - covered);
                book?.note(site.at, { loaded: movedIn, collected: took, fuelPut: keptFuel(fuelMoved), readyAt: readyAfter(inFurnace, covered, site.ms), unfueled,
                    ...(v.lavaAt !== null ? { lavaUntil: lavaBurnsUntil(v.lavaAt, site.ms) } : {}) });
                if (v.full && inFurnace === 0) book?.toldReady(site.at);
                saveJobs(bot);
                if (inFurnace === 0 && v.outputLeft === 0) {
                    lines.push(`I put nothing in the ${site.name} at ${where(site.at)}.`);
                    if (bot.interrupt_code) break;
                    if (site.placed) lines.push(await takeUp(bot, { at: site.at, kind: site.kind, input, product }));
                    else { book?.end(site.at); saveJobs(bot); }
                    continue;
                }
                loadedAny = true;
                const fuel = Object.entries(fuelMoved).map(([name, count]) => plural(count, name));
                const later = leftToLoad(book?.at(site.at));
                lines.push([
                    movedIn > 0 ? `I put ${plural(movedIn, input)}${fuel.length ? ` and ${listOf(fuel)}` : ''} in the ${site.name} at ${where(site.at)}.` : null,
                    took > 0 ? `I took out ${plural(took, product)} that was done.` : null,
                    v.full ? `My bag is full, so ${plural(v.outputLeft, product)} stayed in it.` : null,
                    inFurnace === 0 ? null : unfueled === 0 ? `The ${inFurnace} ${input} in it will be ${product} in ${about(inFurnace * site.ms)}.`
                        : `Its fuel smelts ${covered} of the ${inFurnace} ${input} in it, in ${about(covered * site.ms)}; the rest need more fuel.`,
                    later > 0 ? `${later} more ${input} go in when there is room.` : null,
                ].filter(Boolean).join(' '));
            }
            if (!loadedAny) { say([...notes, ...lines].filter(Boolean).join(' ')); return false; }
            say([...notes, ...lines, '!collectFurnace takes out what is done.'].filter(Boolean).join(' '));
            return true;
        } finally {
            for (const site of sites) if (site.furnace) site.furnace.close();
        }
    }

    /**
     * Goes back to each furnace the bot left smelting, nearest first: takes out what is done, puts in more of
     * the job (and fuel for it) when there is more to go in and the bot carries it, and when a job is over
     * takes back the fuel of its own that is left, and picks up a furnace it placed for the job. One farther off
     * than FAR_RANGE it only tells of.
     * @returns {Promise<boolean>} true when it took anything out
     */
    async function collectFurnace(bot) {
        const say = text => skills.log(bot, text);
        const book = jobs(bot);
        const list = book?.list({ from: bot.entity.position }) ?? [];
        if (list.length === 0) { say('I have nothing smelting in any furnace that I know of.'); return false; }
        const hands = furnaceHands(bot, { wait: sleep, ...handOptions });
        const lines = [];
        let tookAny = false;
        bot.modes?.pause?.('unstuck');
        for (const job of list) {
            if (bot.interrupt_code) break;
            const at = new Vec3(job.x, job.y, job.z);
            const name = kindName(job.kind);
            const ms = msFor(job.kind);
            // Farther than it goes for a furnace: it says where, for the model to decide on the walk.
            if (blocksTo(bot, at) > FAR_RANGE) {
                lines.push(`The ${name} at ${where(at)}${stillInFurnace(job) > 0 ? `, with ${job.input} of mine in it,` : ''} is ${blocksTo(bot, at)} blocks away. That is too far for me to go from here: I have to be within ${FAR_RANGE} blocks of it for !collectFurnace.`);
                continue;
            }
            const opened = await reach(bot, at, hands);
            if (opened.gone) {
                book.end(at);
                lines.push(`The ${name} at ${where(at)} is gone${stillInFurnace(job) > 0 ? `, and the ${job.input} I had in it` : ''}.`);
                continue;
            }
            if (!opened.furnace) { lines.push(`I couldn't get into the ${name} at ${where(at)}: ${opened.problem}.`); continue; }
            const furnace = opened.furnace;
            let over = false;
            try {
                if (!holdsOnly(job, furnace.slots())) {
                    book.end(at);
                    lines.push(`The ${name} at ${where(at)} has someone else's things in it now, so I left it.`);
                    continue;
                }
                const carried = countOf(bot, job.input);
                const visit = await tend(furnace, { input: job.input, product: job.product, more: leftToLoad(job), bag: world.getInventoryCounts(bot),
                    stack: stackOf(bot, job.input), lavaFirst: Boolean(lava.farmNear(bot)), lavaUntil: job.lavaUntil ?? 0, ms });
                const { took, movedIn, fuelMoved, inFurnace, covered } = visit;
                const unfueled = Math.max(0, inFurnace - covered);
                const after = book.note(at, { loaded: movedIn, collected: took, fuelPut: keptFuel(fuelMoved), readyAt: readyAfter(inFurnace, covered, ms), unfueled,
                    ...(visit.lavaAt !== null ? { lavaUntil: lavaBurnsUntil(visit.lavaAt, ms) } : {}) });
                if (visit.full && inFurnace === 0) book.toldReady(at);
                if (took > 0) tookAny = true;
                const parts = [took > 0 ? `From the ${name} at ${where(at)} I took ${plural(took, job.product)}.`
                    : visit.full ? `My bag has no room for what is done in the ${name} at ${where(at)}.`
                    : inFurnace > 0 || visit.outputLeft > 0 ? `Nothing in the ${name} at ${where(at)} was done yet.`
                    : stillInFurnace(job) > 0 ? `The ${job.input} I had in the ${name} at ${where(at)} is gone.` : `The ${name} at ${where(at)} is empty.`];
                if (visit.full) parts.push(`${plural(visit.outputLeft, job.product)} stayed in it until I have room.`);
                if (movedIn > 0) parts.push(`I put in ${plural(movedIn, job.input)} more.`);
                if (inFurnace > 0) {
                    parts.push(unfueled === 0 ? `${inFurnace} ${job.input} still smelting, done in ${about(inFurnace * ms)}.`
                        : `${inFurnace} ${job.input} still in it; its fuel smelts ${covered} of them, and the rest need more fuel.`);
                } else if (visit.outputLeft === 0) {
                    // Nothing of the job left in it: take back what is left of the fuel the bot put in.
                    const fuel = furnace.slots().fuel;
                    const put = fuel ? after.fuelPut[fuel.name] ?? 0 : 0;
                    const back = put > 0 ? await furnace.takeSome('fuel', put) : 0;
                    if (back > 0) parts.push(`I took back ${plural(back, fuel.name)}.`);
                    if (back > 0) book.note(at, { fuelPut: { [fuel.name]: -back } });
                    const fuelStays = back < put && furnace.slots().fuel?.name === fuel.name && furnace.room(fuel.name) === 0;
                    if (fuelStays) parts.push(`My bag is full, so my ${fuel.name} stayed in it.`);
                    const short = leftToLoad(after);
                    if (short > 0) parts.push(`${short} more ${job.input} were to go in, but ${carried > 0 ? 'none went in' : 'I carry none'}.`);
                    over = !bot.interrupt_code && !fuelStays;
                }
                lines.push(parts.join(' '));
            } finally {
                furnace.close();
            }
            if (over) {
                if (job.placed) lines.push(await takeUp(bot, { at, kind: job.kind, input: job.input, product: job.product }));
                else book.end(at);
            }
            saveJobs(bot);
        }
        saveJobs(bot);
        say(lines.filter(Boolean).join(' '));
        return tookAny;
    }

    /**
     * What the bot has smelting where, as it believes: what is in each furnace and when it should be done.
     * Answers at once, without going to look.
     */
    function furnacesText(bot) {
        const list = jobs(bot)?.list({ from: bot.entity.position }) ?? [];
        if (list.length === 0) return 'I have nothing smelting in any furnace.';
        const lines = list.map(job => {
            const inside = stillInFurnace(job);
            const away = blocksTo(bot, job) > FAR_RANGE ? ` (${blocksTo(bot, job)} blocks away)` : '';
            if (inside + leftToLoad(job) === 0) return `- ${kindName(job.kind)} at ${where(job)}${away}: ${job.placed ? 'one I placed, ' : ''}with nothing left to smelt in it`;
            const left = job.readyAt === null ? null : job.readyAt - now();
            const when = left === null ? '' : left <= 0
                ? (job.unfueled > 0 ? `; it should have run out of fuel by now, with ${job.unfueled} still to smelt` : '; it should be done by now')
                : `; done in ${about(left)}${job.unfueled > 0 ? `, but it needs more fuel for ${job.unfueled}` : ''}`;
            const more = leftToLoad(job) > 0 ? `, ${leftToLoad(job)} more to put in` : '';
            return `- ${kindName(job.kind)} at ${where(job)}${away}: ${inside} ${job.input} into ${job.product}${more}${job.collected ? `, ${job.collected} taken out so far` : ''}${when}`;
        });
        return `What I left smelting (as of when I last looked in each):\n${lines.join('\n')}\n!collectFurnace takes out what is done.`;
    }

    /**
     * A line for each job that should be done by now and that the bot hasn't been told about, once. Goes on
     * the next result the model reads, so a bot busy with something else is reminded, as a player glances
     * at the time.
     */
    function readyNotes(bot) {
        const book = jobs(bot);
        const ready = (book?.list() ?? []).filter(job => job.readyAt !== null && job.readyAt <= now() && !job.toldReady);
        for (const job of ready) book.toldReady(job);
        if (ready.length) saveJobs(bot);
        return ready.map(job => {
            const how = blocksTo(bot, job) > FAR_RANGE ? `it is ${blocksTo(bot, job)} blocks away; go near it, then !collectFurnace` : '!collectFurnace';
            return job.unfueled > 0
                ? `The ${kindName(job.kind)} at ${where(job)} has smelted what its fuel covered; ${job.unfueled} ${job.input} wait for more fuel (${how}).`
                : `The ${job.product} in the ${kindName(job.kind)} at ${where(job)} should be done (${how}).`;
        });
    }

    /**
     * Takes everything out of the nearest furnace the bot knows of.
     * @returns {Promise<boolean>} true when the furnace was opened and emptied
     */
    async function clearFurnace(bot) {
        const say = text => skills.log(bot, text);
        const block = knownFurnaces(bot, CLEAR_RANGE, Object.keys(SPEED))[0];
        if (!block) { say('There is no furnace nearby to clear.'); return false; }
        const hands = furnaceHands(bot, { wait: sleep, ...handOptions });
        const name = kindName(editionOf(bot.registry).furnaceOf(block)?.kind);
        const opened = await reach(bot, block.position, hands, block);
        if (!opened.furnace) { say(`I couldn't open the ${name} at ${where(block.position)}: ${opened.problem}.`); return false; }
        const took = [];
        const counts = {}; // what came out, by name
        try {
            // The input first: with it gone the furnace stops burning the fuel.
            for (const which of ['input', 'fuel', 'output']) {
                const stack = await opened.furnace.take(which);
                if (!stack) continue;
                took.push(plural(stack.count, stack.name));
                counts[stack.name] = (counts[stack.name] ?? 0) + stack.count;
            }
            const left = Object.values(opened.furnace.slots()).filter(Boolean);
            // Whatever the bot had smelting in it has come out with the rest, or as much of it as there was room for.
            const book = jobs(bot);
            const job = book?.at(block.position);
            if (job && left.length === 0) book.end(block.position);
            else if (job) {
                book.note(block.position, { collected: (counts[job.input] ?? 0) + (counts[job.product] ?? 0),
                    fuelPut: Object.fromEntries(Object.keys(job.fuelPut).map(name => [name, -(counts[name] ?? 0)])) });
            }
            saveJobs(bot);
            say(took.length === 0 && left.length === 0
                ? `The ${name} at ${where(block.position)} was already empty.`
                : `I cleared the ${name} at ${where(block.position)}${took.length ? `, taking ${listOf(took)}` : ''}.` +
                    (left.length ? ` My inventory was too full to take ${listOf(left.map(s => plural(s.count, s.name)))}.` : ''));
            return left.length === 0;
        } finally {
            opened.furnace.close();
        }
    }

    return { smeltItem, clearFurnace, loadFurnace, collectFurnace, furnacesText, readyNotes };
}
