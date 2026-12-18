import pf from 'mineflayer-pathfinder';
import { actionContext, assertActionOwner, cancellable } from '../action_context.js';
import { toolResult } from '../tool_result.js';

const failures = new WeakMap();
const counts = bot => Object.fromEntries(bot.inventory.items().map(i => [i.name,
    bot.inventory.items().filter(x => x.name === i.name).reduce((sum, x) => sum + x.count, 0)]));

export function blockTypes(type) {
    const types = new Set([type]);
    if (['coal', 'diamond', 'emerald', 'iron', 'gold', 'lapis_lazuli', 'redstone'].includes(type)) types.add(`${type}_ore`);
    for (const name of [...types]) if (name.endsWith('_ore') && !name.startsWith('deepslate_')) types.add(`deepslate_${name}`);
    if (type === 'dirt') types.add('grass_block');
    if (type === 'cobblestone') types.add('stone');
    return types;
}

// Crops are collected only when fully grown. A young plant breaks just as easily and gives back a seed at
// best, so collecting "wheat" used to flatten a whole field. The growth stage is `age` in Java Edition and
// `growth` in Bedrock Edition, whose beetroot block is `beetroot` and ripe at 7. A plant whose stage can't be
// read is not ruled out: it is checked again once the bot stands at it, before anything is broken.
const RIPE_AGE = {wheat: 7, carrots: 7, potatoes: 7, beetroots: 3, beetroot: 7, nether_wart: 3};
export function isUnripeCrop(block) {
    if (!block || !Object.hasOwn(RIPE_AGE, block.name)) return false;
    const props = typeof block.getProperties === 'function' ? block.getProperties() : null;
    const raw = props?.age ?? props?.growth;
    if (raw === undefined || raw === null || raw === '') return false;
    const age = Number(raw);
    return Number.isFinite(age) && age < RIPE_AGE[block.name];
}

// Sugar cane, bamboo and cactus grow up from their bottom block, and only that block regrows the plant. A
// player cuts the stalk above it and leaves it, so collecting does the same: breaking the second block brings
// down everything above it, and the plant grows back. Bedrock Edition calls sugar cane `reeds`.
//
// Which blocks are bottoms is read from the blocks the search found: one of the same kind directly beneath
// means it is not the bottom. One with nothing of its kind seen beneath it is taken for a bottom and left,
// and the block is checked again once the bot stands at it, before anything is broken.
const STALKS = new Set(['sugar_cane', 'reeds', 'bamboo', 'cactus']);
export function plantBases(blocks) {
    const stalks = blocks.filter(block => STALKS.has(block?.name) && block.position);
    const tall = new Set(stalks.map(block => `${block.name} ${block.position.offset(0, 1, 0)}`));
    return new Set(stalks.filter(block => !tall.has(`${block.name} ${block.position}`)).map(block => block.position.toString()));
}
export function isPlantBase(block, below) {
    return STALKS.has(block?.name) && below?.name !== block.name;
}

/**
 * bot.dig, after landing where the bot can (bot.collectBlock.landFirst: a dig's time is fixed when it starts,
 * and is five times as long off the ground), with bot._digEndTime set while it runs: the time the dig will be
 * done, by the dig time when it starts. self_preservation lets a dig that is nearly done finish before it takes
 * the bot up for air; broken off, a dig starts again from nothing.
 */
export async function timedDig(bot, block, ...options) {
    await bot.collectBlock?.landFirst?.(block);
    const end = Date.now() + bot.digTime(block);
    bot._digEndTime = end;
    try {
        return await bot.dig(block, ...options);
    } finally {
        if (bot._digEndTime === end) bot._digEndTime = 0;
    }
}

// The sides of a block as the way each faces, in the order mineflayer numbers them.
const SIDES = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]];
/**
 * Digs a block at a side of it the bot can see. mineflayer picks the side: it casts a ray at the middle of each
 * side that faces the bot, and takes a side when the ray reaches the block no nearer than that middle. Those are
 * two lengths that differ only by rounding, and standing square before a block just one side faces the bot, so
 * rounding the wrong way leaves no side at all: "Block not in view", from right in front of it. That answer is
 * checked with one ray at the middle of the block, and a block the ray reaches is dug at the side it came in by.
 */
export async function digInView(bot, block) {
    try {
        return await timedDig(bot, block, true, 'raycast');
    } catch (error) {
        if (error.message !== 'Block not in view') throw error;
        const eye = bot.entity.position.offset(0, bot.entity.eyeHeight, 0);
        const hit = bot.world.raycast(eye, block.position.offset(0.5, 0.5, 0.5).subtract(eye).normalize(), 5);
        const side = hit?.position?.equals(block.position) ? SIDES[hit.face] : null;
        if (!side) throw error;
        return timedDig(bot, block, true, { x: side[0], y: side[1], z: side[2] });
    }
}

export async function collectBlocks(bot, type, requested, {find, pickup, liquid, afterBreak, exclude = [], now = Date.now} = {}) {
    if (!Number.isSafeInteger(requested) || requested < 1) return toolResult('failed', 'Block count must be a positive integer.', 'bad_args');
    const before = counts(bot);
    const types = blockTypes(type);
    const excluded = new Set((exclude || []).map(p => p.toString()));
    const failed = failures.get(bot) || new Map();
    failures.set(bot, failed);
    for (const [key, info] of failed) {
        const current=info.position&&bot.blockAt(info.position);
        if (now()-info.at>30000 || (current&&(current.stateId??current.type)!==info.state)) failed.delete(key);
    }
    let broken = 0, attempts = 0, blocker = '';
    const confirmed = new Set();
    const attemptedPositions = new Set();
    const perTarget = new Map();
    const interrupt = () => bot.interrupt_code || actionContext(bot)?.signal.aborted;
    const report = message => bot.emit('mining_progress', {message, broken, requested, type});
    const onBlockUpdate = (oldBlock, newBlock) => {
        if (!oldBlock?.position || !types.has(oldBlock.name) || oldBlock.type === newBlock?.type) return;
        const key = oldBlock.position.toString();
        if (!attemptedPositions.has(key)) return;
        if (!confirmed.has(key)) { confirmed.add(key); excluded.add(key); broken++; }
    };
    bot.on('blockUpdate', onBlockUpdate);
    const onDigTarget = block => {
        if (block?.position && types.has(block.name)) attemptedPositions.add(block.position.toString());
    };
    bot.on('action_dig_target', onDigTarget);
    try {
    while (broken < requested && attempts++ < Math.max(6, requested * 4)) {
        if (interrupt()) break;
        assertActionOwner(bot);
        const bases = [...types].some(name => STALKS.has(name)) ? plantBases(find(block => types.has(block.name))) : new Set();
        const blocks = find(block => types.has(block.name) && !isUnripeCrop(block) && (!block.position || (!excluded.has(block.position.toString()) &&
            !bases.has(block.position.toString()) &&
            !failed.has(block.position.toString()))) && (type !== 'water' && type !== 'lava' || block.metadata === 0))
            .filter(block => block.position && !excluded.has(block.position.toString()) && !failed.has(block.position.toString()) &&
                !bases.has(block.position.toString()));
        const target = blocks[0];
        if (!target) {
            const young = find(block => types.has(block.name) && isUnripeCrop(block)).length > 0;
            blocker ||= young ? `The ${type} nearby is not fully grown yet; breaking it now would waste it.`
                : bases.size ? `The ${type} nearby is only the bottom block of each plant; it is left to grow back.`
                : `No reachable ${type} found nearby.`;
            break;
        }
        const key = target.position.toString();
        perTarget.set(key, (perTarget.get(key) || 0) + 1);
        try {
            report(`Approaching ${type}; collected ${broken} of ${requested}.`);
            if (type === 'water' || type === 'lava') {
                if (!await liquid(target)) throw new Error('A bucket and reachable source block are required.');
            } else if (target.boundingBox === 'empty') {
                // A block with no collision box (a crop, a flower, grass) can't be hit by the ray the goal below
                // casts, so that goal was never met and every walk to one timed out. Standing near is enough:
                // nothing hides a plant from the bot standing beside it. And the walk neither digs, places nor
                // leaps: a plant never needs it, and in a field a dug or jumped-on cell takes the crops with it.
                const previous = bot.pathfinder.movements;
                const walking = new pf.Movements(bot);
                walking.canDig = false;
                walking.allowParkour = false;
                walking.allow1by1towers = false;
                walking.scafoldingBlocks = [];
                bot.pathfinder.setMovements(walking);
                try {
                    await cancellable(bot, () => bot.pathfinder.goto(new pf.goals.GoalNear(target.position.x, target.position.y, target.position.z, 2)),
                        20000, () => bot.pathfinder.setGoal(null));
                } finally { if (previous) bot.pathfinder.setMovements(previous); }
            } else {
                // Require a visible face in normal reach. Buried ore first needs a route
                // next to it; retry the visibility goal after tunnelling, never dig blind.
                const goal = new pf.goals.GoalLookAtBlock(target.position, bot.world, {reach: 4.0});
                try {
                    await cancellable(bot, () => bot.pathfinder.goto(goal), 20000, () => bot.pathfinder.setGoal(null));
                } catch (error) {
                    assertActionOwner(bot);
                    if (error.name !== 'NoPath') throw error;
                    await cancellable(bot, () => bot.pathfinder.goto(new pf.goals.GoalGetToBlock(target.position.x, target.position.y, target.position.z)),
                        20000, () => bot.pathfinder.setGoal(null));
                    await cancellable(bot, () => bot.pathfinder.goto(goal), 15000, () => bot.pathfinder.setGoal(null));
                }
            }
            if (type !== 'water' && type !== 'lava') {
                assertActionOwner(bot);
                const block = bot.blockAt(target.position);
                if (!block || !types.has(block.name) || isUnripeCrop(block) ||
                    isPlantBase(block, bot.blockAt(block.position.offset(0, -1, 0)))) { excluded.add(key); continue; }
                await bot.tool.equipForBlock(block);
                if (bot.game.gameMode !== 'creative' && !block.canHarvest(bot.heldItem?.type)) {
                    blocker = `Missing the required tool to harvest ${block.name}.`;
                    break;
                }
                report(`Mining ${block.name}; collected ${broken} of ${requested}.`);
                await cancellable(bot, () => digInView(bot, block), Math.min(bot.digTime(block), 300000) + 8000,
                    () => bot.stopDigging());
                assertActionOwner(bot);
                // The digging dependency waits for a server update, rather than predicting air.
                if (bot.blockAt(block.position)?.type === block.type) throw new Error('Server did not confirm the block break.');
                excluded.add(key);
            }
            if (!confirmed.has(key)) { confirmed.add(key); broken++; }
            report(`Broke ${broken} of ${requested} ${type}; collecting drops.`);
            await cancellable(bot, () => pickup(target), 10000, () => bot.pathfinder.setGoal(null));
            if(afterBreak) await afterBreak();
            blocker = '';
        } catch (error) {
            if (interrupt()) break;
            blocker = `${type} at ${key}: ${error.message}`;
            if (perTarget.get(key) >= 2) {
                failed.set(key, {at: now(), reason: error.message,position:target.position,state:target.stateId??target.type});
                report(`Cannot reach ${type} at ${key}; trying another target.`);
            }
        }
    }
    } finally { bot.off('blockUpdate', onBlockUpdate); bot.off('action_dig_target', onDigTarget); }
    const after = counts(bot);
    const gains = Object.fromEntries(Object.entries(after).filter(([name, count]) => count > (before[name] || 0))
        .map(([name, count]) => [name, count - (before[name] || 0)]));
    const acquired = Object.entries(gains).map(([name, n]) => `${n} ${name}`).join(', ') || 'no items';
    const expected=new Set(types);
    const oreDrops={iron:'raw_iron',gold:'raw_gold',copper:'raw_copper',lapis:'lapis_lazuli',nether_quartz:'quartz',nether_gold:'gold_nugget'};
    for(const name of types) {
        const ore=name.replace(/^deepslate_/,'').replace(/_ore$/,'');
        if(name.endsWith('_ore')) expected.add(oreDrops[ore]||ore);
        for(const id of bot.registry?.blocksByName?.[name]?.drops||[]) {
            const item=bot.registry.items?.[id]?.name;if(item) expected.add(item);
        }
    }
    if(type==='cobblestone'||type==='stone') expected.add('cobblestone');
    if(type==='grass_block'||type==='dirt') expected.add('dirt');
    if(type==='water'||type==='lava') expected.add(`${type}_bucket`);
    if(broken&&bot.game.gameMode!=='creative'&&!Object.keys(gains).some(name=>expected.has(name)))
        blocker ||= 'Blocks broke, but their drops were not acquired.';
    const cancelled = interrupt();
    const status = cancelled ? 'cancelled' : broken >= requested && !blocker ? 'ok' : broken ? 'partial' : 'blocked';
    const text = `Broke ${broken}/${requested} ${type}; acquired ${acquired}.${blocker ? ` Blocker: ${blocker}` : ''}`;
    return toolResult(status, text, cancelled ? 'interrupted' : status === 'ok' ? null : 'incomplete', {broken, requested, gains, blocker});
}
