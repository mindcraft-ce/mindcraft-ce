import * as mc from "../../utils/mcdata.js";
import * as world from "./world.js";
import { worldQueries } from './world_queries.js';
import { collectBlocks, blockTypes } from './mining.js';
import { opening } from './windows.js';
import { assertActionOwner, actionContext, onActionCleanup, cancellable } from '../action_context.js';
import pf from 'mineflayer-pathfinder';
import Vec3 from 'vec3';
import settings from "../../../settings.js";


const blockPlaceDelay = settings.block_place_delay == null ? 0 : settings.block_place_delay;
const useDelay = blockPlaceDelay > 0;

// below this health, out of 20, the bot gets away from mobs instead of fighting them
export const RETREAT_HEALTH = 8;

export function log(bot, message) {
    if (actionContext(bot)?.signal.aborted) {
        console.debug('Cancelled action output:', message);
        return;
    }
    bot.output += message + '\n';
}

// Mode helpers that tolerate bots without a full ModeController, and modes added upstream that CE does not
// define (aggression, for instance). They never throw for an unknown mode.
function modeExists(bot, name) {
    if (!bot.modes) return false;
    return typeof bot.modes.exists === 'function' ? bot.modes.exists(name) : true;
}
function modeIsOn(bot, name) {
    if (!modeExists(bot, name)) return false;
    try { return Boolean(bot.modes.isOn(name)); } catch (err) { return false; }
}
function pauseMode(bot, name) {
    if (!modeExists(bot, name)) return;
    bot.modes.pause?.(name);
}
function unpauseMode(bot, name) {
    if (!modeExists(bot, name)) return;
    bot.modes.unpause?.(name);
}

// mineflayer's waitForTicks, with a timer fallback for the stand-ins tests use.
async function waitForTicks(bot, ticks = 1) {
    if (typeof bot.waitForTicks === 'function') return await bot.waitForTicks(ticks);
    await new Promise(resolve => setTimeout(resolve, 50 * ticks));
}

async function syncInventory(bot) {
    /**
     * Ask the server for the bot's real inventory. The bot's own copy can drift, most often after crafting,
     * and then it holds items that don't exist, so later crafts and placements fail for no visible reason.
     **/
    if (!bot._syncWindow || bot.currentWindow) return;
    // closing the inventory makes the server put back anything left on the cursor or in the crafting grid,
    // which is where items end up when a craft goes wrong
    if (typeof bot.closeWindow === 'function') {
        try { await bot.closeWindow(bot.inventory); } catch (err) { /* closed already, or no window */ }
    }
    await new Promise(resolve => setTimeout(resolve, 100));
    const sync = bot._syncWindow(bot.inventory);
    if (sync && typeof sync.catch === 'function') sync.catch(() => {});
    await Promise.race([Promise.resolve(sync), new Promise(resolve => setTimeout(resolve, 2000))]);
}

async function autoLight(bot) {
    if (!bot.entity || bot.entity.isInWater || bot.entity.onGround === false) return false;
    const pos = world.getPosition(bot);
    if (queryBlock(bot, pos)?.name !== 'air') return false;
    const below = queryBlock(bot, pos.offset(0, -1, 0));
    const s = below?.shapes;
    if (!below || below.boundingBox !== 'block' || !s || s.length !== 1 ||
        s[0][0] !== 0 || s[0][2] !== 0 || s[0][3] !== 1 || s[0][4] !== 1 || s[0][5] !== 1) return false;
    if (world.shouldPlaceTorch(bot)) return await placeTorchHere(bot);
    return false;
}

/** Place a torch where the bot stands. A spot where that fails (on leaves, say) is remembered, and
 *  world.shouldPlaceTorch refuses it from then on, so a torch that cannot go there is tried once and not forever. */
export async function placeTorchHere(bot) {
    const pos = world.getPosition(bot);
    let placed = false;
    try {
        placed = await placeBlock(bot, 'torch', pos.x, pos.y, pos.z, 'bottom', true);
    } catch (err) { /* counts as a failure */ }
    if (!placed && !bot.interrupt_code) {
        bot.torch_failed ??= new Set();
        if (bot.torch_failed.size >= 500) bot.torch_failed.clear();
        bot.torch_failed.add(`${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`);
    }
    return placed;
}

// What a weapon is worth: the damage it does in a second of full strength swings. An item carries no damage of
// its own to sort by, so the best was whichever came first in the inventory: a stone sword before a diamond one.
const TIERS = ['wooden', 'golden', 'stone', 'copper', 'iron', 'diamond', 'netherite'];
const WEAPON_WORTH = { sword: [6.4, 6.4, 8, 8, 9.6, 11.2, 12.8], axe: [5.6, 7, 7.2, 7.2, 8.1, 9, 10], pickaxe: [2.4, 2.4, 3.6, 3.6, 4.8, 6, 7.2], shovel: [2.5, 2.5, 3.5, 3.5, 4.5, 5.5, 6.5] };
function weaponWorth(item) {
    const [tier, kind] = [item.name.split('_')[0], item.name.split('_').pop()];
    return WEAPON_WORTH[kind]?.[TIERS.indexOf(tier)] ?? 0;
}

/** The best thing in the inventory to hit with: a sword or an axe if there is one (tools is false), or else a pickaxe or shovel. */
export function bestWeapon(bot, tools = true) {
    const best = (kinds) => (bot.inventory?.items?.() ?? []).filter(item => kinds.includes(item.name.split('_').pop()) && weaponWorth(item) > 0)
        .sort((a, b) => weaponWorth(b) - weaponWorth(a))[0];
    return best(['sword', 'axe']) ?? (tools ? best(['pickaxe', 'shovel']) : undefined) ?? null;
}

async function equipHighestAttack(bot) {
    const weapon = bestWeapon(bot);
    if (weapon && bot.heldItem !== weapon)
        await bot.equip(weapon, 'hand');
}

// ---- windows: chests, furnaces, crafting tables (y1d) ----

/** Whether a block is within a hand's reach of the bot's eyes, measured to the nearest point of the block. */
function withinReach(bot, block, reach = 4.5) {
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    const p = block.position;
    const near = (v, low) => Math.max(low, Math.min(low + 1, v));
    return eye.distanceTo(new Vec3(near(eye.x, p.x), near(eye.y, p.y), near(eye.z, p.z))) <= reach;
}

/**
 * Makes a crafting table in the inventory grid from planks the bot holds, if what is left after will still make
 * what the table is wanted for. recipes are the ones for that item which need a table.
 */
async function craftOwnTable(bot, recipes) {
    const table_recipes = bot.recipesFor(mc.getItemId('crafting_table'), null, 1, null) ?? [];
    const have = world.getInventoryCounts(bot);
    for (const table_recipe of table_recipes) {
        const table_needs = mc.ingredientsFromPrismarineRecipe(table_recipe);
        const enough = recipes.some(recipe => Object.entries(mc.ingredientsFromPrismarineRecipe(recipe))
            .every(([name, count]) => (have[name] ?? 0) - (table_needs[name] ?? 0) >= count));
        if (!enough) continue;
        try {
            await bot.craft(table_recipe, 1, null);
        } catch (err) {
            await syncInventory(bot);
            return false;
        }
        await syncInventory(bot);
        if (!(world.getInventoryCounts(bot)['crafting_table'] > 0)) return false;
        log(bot, `Crafted a crafting table from ${Object.keys(table_needs).join(', ')}, since there is none to use here.`);
        return true;
    }
    return false;
}

export async function craftRecipe(bot, itemName, num=1) {
    assertActionOwner(bot);
    /**
     * Attempt to craft the given item name from a recipe. May craft many items.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item name to craft.
     * @returns {Promise<boolean>} true if the recipe was crafted, false otherwise.
     * @example
     * await skills.craftRecipe(bot, "stick");
     **/
    let placedTable = false;

    // An item with no crafting recipe, or a name that is no item, gets null here, not an empty list.
    if (!mc.getItemCraftingRecipes(itemName)?.length) {
        log(bot, `${itemName} is either not an item, or it does not have a crafting recipe!`);
        return false;
    }

    // get recipes that don't require a crafting table
    let recipes = bot.recipesFor(mc.getItemId(itemName), null, 1, null);
    let craftingTable = null;
    const craftingTableRange = 16;
    placeTable: if (!recipes || recipes.length === 0) {
        recipes = bot.recipesFor(mc.getItemId(itemName), null, 1, true);
        if(!recipes || recipes.length === 0) break placeTable; //Don't bother going to the table if we don't have the required resources.

        // Look for crafting table
        craftingTable = world.getNearestBlock(bot, 'crafting_table', craftingTableRange);
        // (y1d) a table the bot cannot get its hands on is no table: seen through a wall, across lava, far below.
        // It is walked to here, and given up for one of the bot's own when the walk ends out of reach
        if (craftingTable && typeof bot.entity?.position?.distanceTo === 'function' && !withinReach(bot, craftingTable)) {
            await goToNearestBlock(bot, 'crafting_table', 4, craftingTableRange);
            if (bot.interrupt_code) return false;
            if (!withinReach(bot, craftingTable)) {
                log(bot, `Could not get to the crafting table at ${craftingTable.position}.`);
                craftingTable = null;
            }
        }
        if (craftingTable === null){

            // Try to place crafting table
            let hasTable = world.getInventoryCounts(bot)['crafting_table'] > 0;
            // (y1d) with none to place, one is made from the planks in hand, when enough are left for the recipe after
            if (!hasTable) hasTable = await craftOwnTable(bot, recipes);
            if (hasTable) {
                // Without a spot, or with a table that didn't go down, a table recipe can't be crafted.
                let pos = world.getNearestFreeSpace(bot, 1, 6);
                if (!pos) {
                    log(bot, `Could not find a free space to place a crafting table for ${itemName}.`);
                    return false;
                }
                if (!await placeBlock(bot, 'crafting_table', pos.x, pos.y, pos.z)) {
                    log(bot, `Could not place a crafting table for ${itemName}.`);
                    return false;
                }
                craftingTable = pos && queryBlock(bot, pos)?.name === 'crafting_table' ? queryBlock(bot, pos) : world.getNearestBlock(bot, 'crafting_table', craftingTableRange);
                if (!craftingTable) {
                    log(bot, `Could not find the crafting table placed for ${itemName}.`);
                    return false;
                }
                recipes = bot.recipesFor(mc.getItemId(itemName), null, 1, craftingTable);
                placedTable = true;
            }
            else {
                log(bot, `Crafting ${itemName} requires a crafting table.`);
                return false;
            }
        }
        else {
            recipes = bot.recipesFor(mc.getItemId(itemName), null, 1, craftingTable);
        }
    }
    if (!recipes || recipes.length === 0) {
        log(bot, `You do not have the resources to craft a ${itemName}. It requires: ${Object.entries(mc.getItemCraftingRecipes(itemName)[0][0]).map(([key, value]) => `${key}: ${value}`).join(', ')}.`);
        if (placedTable) {
            await collectBlock(bot, 'crafting_table', 1);
        }
        return false;
    }

    if (craftingTable && !withinReach(bot, craftingTable)) {
        const at = craftingTable.position;
        const reached = await goToPosition(bot, at.x, at.y, at.z, 3);
        if (bot.interrupt_code) return false;
        // A walk that ended short still counts when it brought the table within reach.
        if (!reached && !withinReach(bot, craftingTable)) {
            log(bot, `Could not get to the crafting table to craft ${itemName}.`);
            return false;
        }
    }

    console.log('crafting...');
    // An item can have several recipes, and the bot may hold enough for some of them more times than others.
    // Use the first recipe that can be made `num` times, or else the one that can be made the most times and
    // the others for the rest: sticks from oak planks and then birch planks.
    const inventory = world.getInventoryCounts(bot); //Items in the agents inventory
    const plan = mc.planCrafts(inventory, recipes.map(recipe => mc.ingredientsFromPrismarineRecipe(recipe)), num);
    // The crafts made so far. An interrupt can come between any two of them, so what was planned is not what
    // was made.
    let crafted = 0;
    try {
        const oneAtATime = typeof bot._syncWindow === 'function';
        for (const step of plan.crafts) {
            if (bot.interrupt_code) break;
            if (oneAtATime) {
                // (b7c6151) one craft at a time, with a resync in between: mineflayer sends the clicks of the next
                // craft before the server's replies to the last have arrived.
                for (let i = 0; i < step.num; i++) {
                    if (bot.interrupt_code) break;
                    await opening(bot, () => bot.craft(recipes[step.recipe], 1, craftingTable));
                    crafted++;
                    if (i < step.num - 1) await syncInventory(bot);
                }
            } else {
                await bot.craft(recipes[step.recipe], step.num, craftingTable);
                crafted += step.num;
            }
        }
        await syncInventory(bot);
    } catch (err) {
        await syncInventory(bot);
        log(bot, `Crafting ${itemName} failed: ${err.message}. You have ${world.getInventoryCounts(bot)[itemName] || 0} ${itemName}.`);
        if (placedTable) {
            await collectBlock(bot, 'crafting_table', 1);
        }
        return false;
    }
    if (bot.interrupt_code) {
        log(bot, `Crafting ${itemName} was stopped after ${crafted} of ${num} crafts. You now have ${world.getInventoryCounts(bot)[itemName] || 0} ${itemName}.`);
        return false;
    }
    if (plan.num < num) {
        const missing = plan.limitingResources.join(' and ');
        log(bot, `Not enough ${missing} to craft ${num}, crafted ${plan.num}. You now have ${world.getInventoryCounts(bot)[itemName]} ${itemName}.`);
    }
    else log(bot, `Successfully crafted ${itemName}, you now have ${world.getInventoryCounts(bot)[itemName]} ${itemName}.`);
    if (placedTable) {
        await collectBlock(bot, 'crafting_table', 1);
    }

    //Equip any armor the bot may have crafted.
    //There is probablly a more efficient method than checking the entire inventory but this is all mineflayer-armor-manager provides. :P
    // It is awaited so the next action doesn't start while the bot is still moving armor around. The craft
    // has already succeeded, so armor that fails to go on is only reported.
    try {
        await bot.armorManager.equipAll();
    } catch (err) {
        log(bot, `Could not put on armor: ${err.message}`);
    }

    return true;
}

export async function wait(bot, milliseconds) {
    assertActionOwner(bot);
    /**
     * Waits for the given number of milliseconds.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} milliseconds, the number of milliseconds to wait.
     * @returns {Promise<boolean>} true if the wait was successful, false otherwise.
     * @example
     * await skills.wait(bot, 1000);
     **/
    // setTimeout is disabled to prevent unawaited code, so this is a safe alternative that enables interrupts
    let timeLeft = milliseconds;
    let startTime = Date.now();
    
    while (timeLeft > 0) {
        if (bot.interrupt_code) return false;
        
        let waitTime = Math.min(2000, timeLeft);
        await new Promise(resolve => setTimeout(resolve, waitTime));
        
        let elapsed = Date.now() - startTime;
        timeLeft = milliseconds - elapsed;
    }
    return true;
}

// How long a command's reply is waited for, and how long more lines of it are waited for once it has begun.
const COMMAND_REPLY_MS = 1000;
const COMMAND_MORE_LINES_MS = 100;

// The translation keys of a server message and of the pieces it is made of.
function translationKeys(message, keys = []) {
    if (!message || typeof message !== 'object') return keys;
    if (typeof message.translate === 'string') keys.push(message.translate);
    for (const part of [...(message.with ?? []), ...(message.extra ?? [])]) translationKeys(part, keys);
    return keys;
}

// Whether a system message reads as the reply to a command. Commands answer with their own messages
// ("commands.fill.success", "argument.block.id.invalid", "command.unknown.command"), while deaths,
// advancements and players joining have keys of their own. A message with no key at all is plain text, as
// some servers and plugins send, and is taken unless it is a player joining or leaving.
const COMMAND_REPLY_KEY = /^(commands?|arguments?|parsing|permissions)\./;
function isCommandReply(text, position, message) {
    if (position === 'chat' || position === 'game_info') return false;
    const keys = translationKeys(message);
    if (keys.length > 0) return keys.some(key => COMMAND_REPLY_KEY.test(key));
    return !/(joined|left) the game$/.test(text);
}

export async function runCommand(bot, command) {
    assertActionOwner(bot);
    /**
     * Run a server command like /fill, /setblock or /tp and get the server's reply. Needs cheat mode. Prefer this over bot.chat for commands, since the reply says why a command failed. Errors are always reported. Success messages are too, unless the server has command feedback turned off, so no reply does not by itself mean the command failed: check the world when it matters.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} command, the command to run, with or without the leading slash.
     * @returns {Promise<string|null>} the server's reply, or null when the command was not sent (cheat mode is off) or no reply came.
     * @example
     * let reply = await skills.runCommand(bot, '/fill 10 64 10 14 64 14 oak_planks');
     * log(bot, reply ?? 'no reply'); // "Successfully filled 25 block(s)"
     **/
    if (!command.startsWith('/')) command = '/' + command;
    if (!modeIsOn(bot, 'cheat')) {
        log(bot, `Cannot run ${command}: commands need cheat mode, which is off.`);
        return null;
    }
    const replies = [];
    const onMessage = (text, position, message) => {
        if (isCommandReply(text, position, message)) replies.push(text);
    };
    bot.on('messagestr', onMessage);
    try {
        bot.chat(command);
        // a reply usually arrives within a tick or two, later on a busy server; then allow a moment for any
        // extra lines
        const start = Date.now();
        while (replies.length === 0 && Date.now() - start < COMMAND_REPLY_MS && !bot.interrupt_code) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        if (replies.length > 0) await new Promise(resolve => setTimeout(resolve, COMMAND_MORE_LINES_MS));
    } finally {
        bot.removeListener('messagestr', onMessage);
    }
    if (replies.length === 0) {
        log(bot, `${command} got no reply.`);
        return null;
    }
    const reply = replies.join('\n');
    log(bot, `${command} -> ${reply}`);
    return reply;
}

// How long a /fill that got no reply is given to show its blocks.
const FILL_SHOWS_MS = 2000;

export async function fillBlocks(bot, blockType, x1, y1, z1, x2, y2, z2) {
    assertActionOwner(bot);
    /**
     * Fill a box with one block type. With cheats this is a single /fill, otherwise every block is placed by hand from the bottom layer up. Use "air" to clear a box.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} blockType, the type of block to fill with. In cheat mode it can include a block state, like "oak_stairs[facing=north]".
     * @param {number} x1, the x coordinate of one corner of the box.
     * @param {number} y1, the y coordinate of one corner of the box.
     * @param {number} z1, the z coordinate of one corner of the box.
     * @param {number} x2, the x coordinate of the opposite corner.
     * @param {number} y2, the y coordinate of the opposite corner.
     * @param {number} z2, the z coordinate of the opposite corner.
     * @returns {Promise<boolean>} true if every block in the box was filled, false otherwise.
     * @example
     * let p = world.getPosition(bot);
     * await skills.fillBlocks(bot, "stone_bricks", p.x + 2, p.y, p.z, p.x + 6, p.y + 3, p.z);
     **/
    const [min_x, max_x] = [Math.floor(Math.min(x1, x2)), Math.floor(Math.max(x1, x2))];
    const [min_y, max_y] = [Math.floor(Math.min(y1, y2)), Math.floor(Math.max(y1, y2))];
    const [min_z, max_z] = [Math.floor(Math.min(z1, z2)), Math.floor(Math.max(z1, z2))];
    const volume = (max_x - min_x + 1) * (max_y - min_y + 1) * (max_z - min_z + 1);
    const block_name = blockType.split('[')[0];
    if (block_name !== 'air' && mc.getBlockId(block_name) == null && mc.getItemId(block_name) == null) {
        log(bot, `Cannot fill, ${block_name} is not a block type.`);
        return false;
    }

    if (modeIsOn(bot, 'cheat')) {
        const reply = await runCommand(bot, `/fill ${min_x} ${min_y} ${min_z} ${max_x} ${max_y} ${max_z} ${blockType}`);
        if (/successfully filled [1-9]\d* block\(s\)/i.test(reply ?? '')) {
            log(bot, `Filled (${min_x}, ${min_y}, ${min_z}) to (${max_x}, ${max_y}, ${max_z}) with ${blockType}.`);
            return true;
        }
        // The reply can't be relied on (feedback off, a localized message, no-op or refused fill), so verify
        // every block in the box, not just its two corners.
        const firstWrong = () => {
            for (let y = min_y; y <= max_y; y++) {
                for (let x = min_x; x <= max_x; x++) {
                    for (let z = min_z; z <= max_z; z++) {
                        const block = queryBlock(bot, new Vec3(x, y, z));
                        if (!block || block.name !== block_name) return { block, position: new Vec3(x, y, z) };
                    }
                }
            }
            return null;
        };
        // A reply means the fill has run, and its blocks are in by now. With none, the server may only be slow,
        // and the blocks are given a while to show up before the fill is called a failure.
        const until = Date.now() + (reply === null ? FILL_SHOWS_MS : 0);
        let wrong;
        do {
            await new Promise(resolve => setTimeout(resolve, 150));
            wrong = firstWrong();
        } while (wrong && Date.now() < until && !bot.interrupt_code);
        const said = reply?.trim() ?? '';
        if (wrong) {
            const reason = wrong.block
                ? `the block at ${wrong.position} is ${wrong.block.name}, not ${block_name}`
                : `the block at ${wrong.position} could not be read`;
            const serverSaid = said && !/no blocks were filled/i.test(said) ? ` Server said: ${said}` : '';
            log(bot, `Fill failed, ${reason}.${serverSaid}`);
            return false;
        }
        if (/no blocks were filled/i.test(said)) log(bot, `That is not an error, the box was already ${block_name}.`);
        else log(bot, `Filled (${min_x}, ${min_y}, ${min_z}) to (${max_x}, ${max_y}, ${max_z}) with ${blockType}.`);
        return true;
    }

    const max_volume = 1000;
    if (volume > max_volume) {
        log(bot, `Cannot fill ${volume} blocks by hand, the limit is ${max_volume}. Fill a smaller box.`);
        return false;
    }
    let placed = 0;
    let already = 0;
    let failed = [];
    for (let y = min_y; y <= max_y; y++) {
        for (let x = min_x; x <= max_x; x++) {
            for (let z = min_z; z <= max_z; z++) {
                if (bot.interrupt_code) return false;
                const existing = queryBlock(bot, new Vec3(x, y, z));
                if (existing && existing.name === block_name) {
                    already++;
                    continue;
                }
                const success = await placeBlock(bot, block_name, x, y, z);
                if (success) placed++;
                else if (queryBlock(bot, new Vec3(x, y, z))?.name === block_name) already++; // something else placed it first
                else failed.push(`(${x}, ${y}, ${z})`);
            }
        }
    }
    log(bot, `Filled ${placed} of ${volume} blocks with ${block_name}.`
        + (already > 0 ? ` ${already} were already ${block_name}.` : '')
        + (failed.length > 0 ? ` Failed at ${failed.length} positions: ${failed.slice(0, 20).join(' ')}` : ''));
    return failed.length === 0;
}

export async function smeltItem(bot, itemName, num=1, furnace_block=null) {
    assertActionOwner(bot);
    /**
     * Puts 1 coal in furnace and smelts the given item name, waits until the furnace runs out of fuel or input items.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item name to smelt. Ores must contain "raw" like raw_iron.
     * @param {number} num, the number of items to smelt. Defaults to 1.
     * @param {Block} furnace_block, the furnace to smelt in. Defaults to the nearest one, or one placed from the inventory.
     * @returns {Promise<boolean>} true if the item was smelted, false otherwise. Fail
     * @example
     * await skills.smeltItem(bot, "raw_iron");
     * await skills.smeltItem(bot, "beef");
     **/

    if (!mc.isSmeltable(itemName)) {
        log(bot, `Cannot smelt ${itemName}. Hint: make sure you are smelting the 'raw' item.`);
        return false;
    }

    let placedFurnace = false;
    let furnaceBlock = undefined;
    const furnaceRange = 16;
    furnaceBlock = furnace_block ?? world.getNearestBlock(bot, 'furnace', furnaceRange);
    if (!furnaceBlock){
        // Try to place furnace
        let hasFurnace = world.getInventoryCounts(bot)['furnace'] > 0;
        if (hasFurnace) {
            // Without a spot, or with a furnace that didn't go down, there is nothing to smelt in.
            let pos = world.getNearestFreeSpace(bot, 1, furnaceRange);
            if (!pos) {
                log(bot, `Could not find a free space to place a furnace for ${itemName}.`);
                return false;
            }
            if (!await placeBlock(bot, 'furnace', pos.x, pos.y, pos.z)) {
                log(bot, `Could not place a furnace for ${itemName}.`);
                return false;
            }
            furnaceBlock = world.getNearestBlock(bot, 'furnace', furnaceRange);
            if (!furnaceBlock) {
                log(bot, `Could not find the furnace placed for ${itemName}.`);
                return false;
            }
            placedFurnace = true;
        }
    }
    if (!furnaceBlock){
        log(bot, `There is no furnace nearby and you have no furnace.`);
        return false;
    }
    if (bot.entity.position.distanceTo(furnaceBlock.position) > 4) {
        if (furnace_block) {
            if (!await goToPosition(bot, furnaceBlock.position.x, furnaceBlock.position.y, furnaceBlock.position.z, 3)) {
                log(bot, `Could not get to the furnace to smelt ${itemName}.`);
                return false;
            }
        } else if (!await goToNearestBlock(bot, 'furnace', 4, furnaceRange)) {
            log(bot, `Could not get to the furnace to smelt ${itemName}.`);
            return false;
        }
    }
    pauseMode(bot, 'unstuck');
    // asked before the furnace is opened: no window is opened for nothing
    let inv_counts = world.getInventoryCounts(bot);
    if (!inv_counts[itemName] || inv_counts[itemName] < num) {
        log(bot, `You do not have enough ${itemName} to smelt.`);
        if (placedFurnace)
            await collectBlock(bot, 'furnace', 1);
        return false;
    }
    await bot.lookAt(furnaceBlock.position);

    console.log('smelting...');
    let furnace;
    try {
        furnace = await opening(bot, () => bot.openFurnace(furnaceBlock));
    } catch (err) {
        if (!bot.interrupt_code) log(bot, `The furnace at ${furnaceBlock.position} did not open.`);
        if (placedFurnace) await collectBlock(bot, 'furnace', 1);
        return false;
    }
    // However the smelt ends, even with a take that throws (an inventory too full for the output), the window
    // is closed and a furnace placed for it is taken back.
    try {
        // A furnace that burns with another kind of item in it is somebody's work: it and its output are left
        // alone. A cold one only has leftovers in it. So the slots are read before anything is taken out.
        let input_item = furnace.inputItem();
        const other_input = input_item && input_item.type !== mc.getItemId(itemName) && input_item.count > 0;
        if (other_input) {
            const lit = queryBlock(bot, furnaceBlock.position)?.getProperties?.().lit;
            if (lit === true || lit === 'true') {
                log(bot, `The furnace is currently smelting ${mc.getItemName(input_item.type)}. Wait for it, use another furnace, or empty this one with clearFurnace.`);
                return false;
            }
        }
        // what the last one to use the furnace left in its output is taken out: of another kind it stops the
        // furnace, and of the same kind it would be counted as smelted here
        if (furnace.outputItem()) {
            const left = await furnace.takeOutput();
            if (left) log(bot, `Took ${left.count} ${left.name} that was already in the furnace's output.`);
        }
        if (other_input) {
            const left = await furnace.takeInput();
            log(bot, `Took ${left?.count ?? input_item.count} ${mc.getItemName(input_item.type)} that was left in the cold furnace's input.`);
        }

        // fuel the furnace
        if (!furnace.fuelItem()) {
            let fuel = mc.getSmeltingFuel(bot);
            if (!fuel) {
                log(bot, `You have no fuel to smelt ${itemName}, you need coal, charcoal, or wood.`);
                return false;
            }
            log(bot, `Using ${fuel.name} as fuel.`);

            const put_fuel = Math.ceil(num / mc.getFuelSmeltOutput(fuel.name));

            if (fuel.count < put_fuel) {
                log(bot, `You don't have enough ${fuel.name} to smelt ${num} ${itemName}; you need ${put_fuel}.`);
                return false;
            }
            await furnace.putFuel(fuel.type, null, put_fuel);
            log(bot, `Added ${put_fuel} ${mc.getItemName(fuel.type)} to furnace fuel.`);
            console.log(`Added ${put_fuel} ${mc.getItemName(fuel.type)} to furnace fuel.`);
        }
        // put the items in the furnace
        await furnace.putInput(mc.getItemId(itemName), null, num);
        // wait for the items to smelt
        let total = 0;
        let smelted_item = null;
        await new Promise(resolve => setTimeout(resolve, 200));
        let last_collected = Date.now();
        while (total < num) {
            await new Promise(resolve => setTimeout(resolve, 1000));
            if (furnace.outputItem()) {
                smelted_item = await furnace.takeOutput();
                if (smelted_item) {
                    total += smelted_item.count;
                    last_collected = Date.now();
                }
            }
            if (Date.now() - last_collected > 11000) {
                break; // if nothing has been collected in 11 seconds, stop
            }
            if (bot.interrupt_code) {
                break;
            }
        }
        // take all remaining in input/fuel slots
        if (furnace.inputItem()) {
            await furnace.takeInput();
        }
        if (furnace.fuelItem()) {
            await furnace.takeFuel();
        }

        if (total === 0) {
            log(bot, `Failed to smelt ${itemName}.`);
            return false;
        }
        if (total < num) {
            log(bot, `Only smelted ${total} ${mc.getItemName(smelted_item.type)}.`);
            return false;
        }
        log(bot, `Successfully smelted ${itemName}, got ${total} ${mc.getItemName(smelted_item.type)}.`);
        return true;
    } finally {
        try { await bot.closeWindow(furnace); } catch (err) { /* closed already */ }
        await syncInventory(bot);
        if (placedFurnace) await collectBlock(bot, 'furnace', 1);
    }
}

export async function clearNearestFurnace(bot, furnace_block=null) {
    assertActionOwner(bot);
    /**
     * Clears the nearest furnace of all items.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {Block} furnace_block, the furnace to clear. Defaults to the nearest one.
     * @returns {Promise<boolean>} true if the furnace was cleared, false otherwise.
     * @example
     * await skills.clearNearestFurnace(bot);
     **/
    let furnaceBlock = furnace_block ?? world.getNearestBlock(bot, 'furnace', 32);
    if (!furnaceBlock) {
        log(bot, `No furnace nearby to clear.`);
        return false;
    }
    if (bot.entity.position.distanceTo(furnaceBlock.position) > 4) {
        if (furnace_block) await goToPosition(bot, furnaceBlock.position.x, furnaceBlock.position.y, furnaceBlock.position.z, 3);
        else await goToNearestBlock(bot, 'furnace', 4, 32);
    }

    console.log('clearing furnace...');
    let furnace;
    try { furnace = await opening(bot, () => bot.openFurnace(furnaceBlock)); }
    catch (err) {
        if (!bot.interrupt_code) log(bot, `The furnace at ${furnaceBlock.position} did not open.`);
        return false;
    }
    // take the items out of the furnace
    let smelted_item, intput_item, fuel_item;
    if (furnace.outputItem())
        smelted_item = await furnace.takeOutput();
    if (furnace.inputItem())
        intput_item = await furnace.takeInput();
    if (furnace.fuelItem())
        fuel_item = await furnace.takeFuel();
    try { await bot.closeWindow(furnace); } catch (err) { /* closed already */ }
    await syncInventory(bot);
    let smelted_name = smelted_item ? `${smelted_item.count} ${smelted_item.name}` : `0 smelted items`;
    let input_name = intput_item ? `${intput_item.count} ${intput_item.name}` : `0 input items`;
    let fuel_name = fuel_item ? `${fuel_item.count} ${fuel_item.name}` : `0 fuel items`;
    log(bot, `Cleared furnace, received ${smelted_name}, ${input_name}, and ${fuel_name}.`);
    return true;
}


// ---- ranged fighting -------------------------------------------------------------------------------------------

function hasBow(bot) {
    const items = bot.inventory?.items?.() ?? [];
    const off = bot.inventory?.slots?.[45];
    return items.some(i => i.name === 'bow') && (items.some(i => i.name.includes('arrow')) || (off && off.name.includes('arrow')));
}

export function hasMeleeWeapon(bot) {
    return (bot.inventory?.items?.() ?? []).some(i => i.name.includes('sword') || (i.name.includes('axe') && !i.name.includes('pickaxe')));
}

function entityAlive(bot, entity) {
    if (!entity || entity.isValid === false) return false;
    const near = world.getNearbyEntities(bot, 128);
    if (!near.includes(entity)) return false;
    // (y1b) a mob is dead at the blow that takes its health to nothing, and has dropped what it drops. The server
    // takes it away a second later, when it has fallen over: a second that used to be spent swinging at it
    const health = entity.type === 'player' ? null : entity.metadata?.[9];
    return !(typeof health === 'number' && health <= 0);
}

/** The look direction that lands a fully drawn arrow on a point, or null when it is out of reach. */
function bowAim(bot, point, speed = 3, from = null) {
    const eye = (from ?? bot.entity.position).offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    const dx = point.x - eye.x, dz = point.z - eye.z, dy = point.y - eye.y;
    const dist = Math.hypot(dx, dz);
    const yaw = Math.atan2(-dx, -dz);
    let best = null;
    // (y1a) a target more than 40 degrees up (a phantom circling overhead) is out of the flat shots looked through
    // for everything else: for it, the steep ones from the line to it upward, in finer steps, since up there a
    // quarter of a degree is most of a block
    const up = Math.atan2(dy, dist) * 180 / Math.PI;
    const [low, high, by] = up > 40 ? [Math.floor(up), 89, 0.1] : [-80, 45, 0.25];
    for (let deg = low; deg <= high; deg += by) {
        const pitch = deg * Math.PI / 180;
        let vx = speed * Math.cos(pitch), vy = speed * Math.sin(pitch), x = 0, y = 0, px = 0, py = 0, t = 0;
        while (x < dist && t < 100) { px = x; py = y; x += vx; y += vy; vx *= 0.99; vy = vy * 0.99 - 0.05; t++; }
        if (x < dist) continue;
        const f = x === px ? 0 : (dist - px) / (x - px);
        const miss = Math.abs(py + (y - py) * f - dy);
        if (!best || miss < best.miss) best = { yaw, pitch, ticks: t, miss };
    }
    return best && best.miss < 0.75 ? best : null;
}

/** True when nothing solid is on the straight line from the bot's eyes to the point. */
function clearShot(bot, point, over_fences = false, from = null) {
    const eye = (from ?? bot.entity.position).offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    const delta = point.minus(eye);
    const len = delta.norm();
    const steps = Math.ceil(len / 0.4);
    for (let i = 1; i < steps; i++) {
        const p = eye.plus(delta.scaled(i / steps));
        const block = queryBlock(bot, p);
        if ((block && block.boundingBox === 'block' && !(over_fences && /fence|wall|pane|bars/.test(block.name)))
            || (!block && unknownUnseen(bot, p))) return false;
    }
    return true;
}

/** True when an arrow fired at (yaw, pitch, speed) reaches target_pos without hitting a solid block along its arc. */
function clearArc(bot, yaw, pitch, speed, ticks, target_pos, over_fences = true, from = null) {
    const eye = (from ?? bot.entity.position).offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    let vx = -Math.sin(yaw) * Math.cos(pitch) * speed;
    let vy = Math.sin(pitch) * speed;
    let vz = -Math.cos(yaw) * Math.cos(pitch) * speed;
    let x = eye.x, y = eye.y, z = eye.z;
    const max_t = Math.min(ticks + 1, 80);
    for (let t = 0; t < max_t; t++) {
        for (let s = 1; s <= 3; s++) {
            const px = x + vx * (s / 3);
            const py = y + vy * (s / 3);
            const pz = z + vz * (s / 3);
            // stop once near the target so its own ledge/pen lip never causes a false block
            if (target_pos && Math.hypot(px - target_pos.x, pz - target_pos.z) < 1.5 && Math.abs(py - target_pos.y) < 1.8) {
                return true;
            }
            const p = new Vec3(px, py, pz);
            const block = queryBlock(bot, p);
            if ((block && block.boundingBox === 'block' && !(over_fences && /fence|wall|pane|bars/.test(block.name)))
                || (!block && unknownUnseen(bot, p))) {
                return false;
            }
        }
        x += vx; y += vy; z += vz;
        vx *= 0.99; vy = vy * 0.99 - 0.05; vz *= 0.99;
    }
    return true;
}

/** Returns bowAim when the arrow's ballistic arc also clears blocks (ceilings, overhangs, posts), else null. */
function canHitWithBow(bot, point, speed = 3, over_fences = true, from = null) {
    const aim = bowAim(bot, point, speed, from);
    if (!aim) return null;
    return clearArc(bot, aim.yaw, aim.pitch, speed, aim.ticks, point, over_fences, from) ? aim : null;
}

function aimPoint(entity) {
    return entity.position.offset(0, (entity.height ?? 1.8) * 0.65, 0);
}

/**
 * Draws the bow fully and shoots one arrow at the entity, leading it by how it moved while the bow was drawn.
 * Returns false when no shot could be made.
 */
async function shootArrow(bot, entity) {
    const bow_item = bot.inventory.items().find(i => i.name === 'bow');
    if (!bow_item) return false;
    if (bot.heldItem?.name !== 'bow') await bot.equip(bow_item, 'hand');
    if (!bowAim(bot, aimPoint(entity))) return false;
    bot.activateItem();
    const start = Date.now();
    let from = entity.position.clone(), from_t = start, vel = new Vec3(0, 0, 0);
    let aim = null;
    while (Date.now() - start < 1150) {
        if (!entityAlive(bot, entity) || bot.interrupt_code) break;
        const now = Date.now();
        // (y2e) what will be on the bot in half a second is shot at now, half drawn: at that range the arrow does not
        // miss, and a full draw is let go with the thing already there. A phantom comes down at 12 blocks a second
        if (now - start >= 400) {
            const to_bot = bot.entity.position.minus(entity.position);
            const dist = to_bot.norm();
            const nearing = dist > 0.1 ? vel.dot(to_bot) / dist * 20 : 0; // blocks a second
            if (dist < 3.5 || (nearing > 1 && (dist - 3) / nearing < 0.5)) break;
        }
        if (now - from_t >= 300) {
            vel = entity.position.minus(from).scaled(50 / (now - from_t)); // blocks a tick
            if (entity.name !== 'phantom') vel.y = 0; // (y1a) a phantom comes down at the bot: its height is most of its movement
            from = entity.position.clone(); from_t = now;
        }
        let point = aimPoint(entity);
        aim = bowAim(bot, point);
        if (aim) aim = bowAim(bot, point.plus(vel.scaled(aim.ticks))) ?? aim;
        if (aim) await bot.look(aim.yaw, aim.pitch, true);
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (aim) await bot.look(aim.yaw, aim.pitch, true);
    await new Promise(resolve => setTimeout(resolve, 100));
    bot.deactivateItem();
    await new Promise(resolve => setTimeout(resolve, 150));
    return !!aim;
}

/**
 * Fights an entity with the bow until it is dead, it comes into sword reach, the arrows run out or no shot can be made.
 * Returns 'dead', 'close', 'interrupted' or 'blocked'.
 */
async function shootUntilDead(bot, entity, melee_range = 0, look_for_shot = true) {
    let blocked = 0;
    while (entityAlive(bot, entity)) {
        if (bot.interrupt_code) return 'interrupted';
        if (!hasBow(bot)) return 'blocked';
        if (melee_range && bot.entity.position.distanceTo(entity.position) < melee_range) return 'close';
        if (!clearShot(bot, aimPoint(entity)) || !bowAim(bot, aimPoint(entity))) {
            // step to another spot nearby and look again
            if (!look_for_shot || ++blocked > 8) return 'blocked';
            const p = bot.entity.position;
            const movements = new pf.Movements(bot);
            movements.canDig = false; movements.allow1by1towers = false; movements.scafoldingBlocks = [];
            bot.pathfinder.setMovements(movements);
            const goal = new pf.goals.GoalNear(p.x + Math.round(Math.random() * 6 - 3), p.y, p.z + Math.round(Math.random() * 6 - 3), 0);
            try { await Promise.race([bot.pathfinder.goto(goal), new Promise(resolve => setTimeout(resolve, 3000))]); } catch (err) {/* no way there */}
            bot.pathfinder.stop();
            continue;
        }
        blocked = 0;
        await shootArrow(bot, entity);
    }
    return 'dead';
}

// ---- fighting archers ------------------------------------------------------------------------------------------

const ARCHERS = ['skeleton', 'stray', 'bogged'];

function headPoint(entity) {
    return entity.position.offset(0, (entity.height ?? 1.8) * 0.9, 0);
}

/** Where to aim at an archer: the body if both straight line and arc clear, else the head. */
function duelPoint(bot, entity, from = null) {
    const body = aimPoint(entity);
    return clearShot(bot, body, false, from) && canHitWithBow(bot, body, 3, true, from) ? body : headPoint(entity);
}

/** True when the bot has a bow and arrows for it. */
export function canShoot(bot) {
    return hasBow(bot);
}

// ---- what flies and shoots: ghasts and blazes ----
// A sword does not reach them and they need no path to the bot, so the bow is the only answer. Before this the
// bow was drawn for skeletons only, and a bot with a bow stood under a ghast until it died.
// (y1a) and phantoms: nothing shot at them, and a bot with a bow stood under one until the arena ended.
const FLYERS = ['ghast', 'blaze', 'phantom'];

/**
 * True for a slime or a magma cube the bot has no quarrel with. It hops slowly and harms only by touch, and going
 * at one took a bot out of a safe spot, down a cave or across a lava shore, into a fight it could not win. So
 * self_defense swipes at one in reach without stopping, and it is fought when the bot has just been hit with it at
 * its side. With aggression on, one within 8 blocks is an enemy like any other: aggression goes only to what there
 * is a short plain walk to (world.isEasyPath), which is what keeps the bot out of the cave and off the shore now.
 */
export function farCube(bot, entity) {
    if (entity?.name !== 'slime' && entity?.name !== 'magma_cube') return false;
    const distance = entity.position.distanceTo(bot.entity.position);
    const hit_by_it = Date.now() - bot.lastDamageTime < 3000 && distance < 3.5;
    const sought = distance < 8 && !!bot.modes?.isOn('aggression');
    return !hit_by_it && !sought;
}

/**
 * (y1a) True for a ghast or a phantom that is not within a sword's reach: there is no walking up to it, and a path
 * "to" it is a bridge or a tower built toward where it hangs. Without a bow such a one is not fought and not run
 * from: the reflexes hit its fireball back, or hit it when it swoops.
 */
export function aloft(bot, entity) {
    if (entity?.name !== 'ghast' && entity?.name !== 'phantom') return false;
    const eye = bot.entity.position.offset(0, 1.62, 0);
    const half = (entity.height ?? 1) / 2;
    return entity.position.offset(0, half, 0).distanceTo(eye) > 3.5 + half;
}

/** (y2a) True for a mob with no floor within three blocks under it: there is no walking up to where it is. */
export function inMidAir(bot, entity) {
    for (let dy = 0; dy <= 3; dy++) {
        const block = queryBlock(bot, entity.position.offset(0, -0.1 - dy, 0));
        if (!block || block.boundingBox === 'block') return false;
    }
    return true;
}

export function isFlyer(entity) {
    return FLYERS.includes(entity?.name);
}

/** The ghasts and blazes the bot has a line to within the range, nearest first. */
export function flyersInSight(bot, range = 48) {
    const me = bot.entity.position;
    return world.getNearbyEntities(bot, Infinity)
        .filter(e => FLYERS.includes(e.name) && e.isValid !== false && mc.isHostile(e) && e.position.distanceTo(me) <= range && clearShot(bot, aimPoint(e), true))
        .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
}

/**
 * (y2e) What walks at the bot and can be shot on its way: hostile, in sight, further off than a few steps, with a
 * creeper first (it is the one that must not arrive) and then the nearest. Archers are not among them: they are
 * duelled from behind the shield (fightArchers). Nothing when the arrows are few: those are for what only an
 * arrow reaches.
 */
const SHOOT_WALKERS_TO = 26, SHOOT_WALKERS_FROM = 7;
// An arrow takes 1.3 s to draw and the sword 0.4 s more to have in hand, and a blow lands from 3 blocks: what will
// be that near by then is met with the sword, not shot at. How fast each comes is measured, since kinds differ (a
// zombie 2.3 blocks a second, a vindicator 5.3): never taken for slower than a zombie, and for fast until measured.
const ARROW_S = 1.7, COMES_AT_LEAST = 2.5, COMES_UNKNOWN = 5.5;
const nearing = new Map(); // entity id -> { d, t, speed }
function comingSpeed(bot, e) {
    const now = Date.now(), d = e.position.distanceTo(bot.entity.position);
    let seen = nearing.get(e.id);
    if (!seen) {
        if (nearing.size > 300) nearing.clear();
        nearing.set(e.id, seen = { d, t: now, speed: null });
    }
    else if (now - seen.t >= 300) {
        const speed = (seen.d - d) / ((now - seen.t) / 1000);
        // the fastest of the last few seconds: one that stood for a moment has not become slow
        seen.speed = now - seen.t > 4000 || seen.speed === null ? speed : Math.max(speed, seen.speed * 0.85);
        seen.d = d; seen.t = now;
    }
    return seen.speed === null ? COMES_UNKNOWN : Math.max(seen.speed, COMES_AT_LEAST);
}
function arrivesSoon(bot, e) {
    return e.position.distanceTo(bot.entity.position) < 3.5 + comingSpeed(bot, e) * ARROW_S;
}
/**
 * (y2e) True when something that hits by hand will be on the bot before an arrow could be let go and the sword
 * taken, or a witch or a pillager has the bot inside its own reach: standing there with a bow is a duel they win,
 * and the bot with a sword runs at them (meleeFight) as it does at an archer when it has no shield.
 */
export function walkerArrives(bot) {
    const me = bot.entity.position;
    const armed = hasMeleeWeapon(bot);
    for (const e of world.getNearbyEntities(bot, Infinity)) {
        if (e === bot.entity || e.position.distanceTo(me) > 16 || !mc.isHostile(e) || FLYERS.includes(e.name) || ARCHERS.includes(e.name) || !entityAlive(bot, e)) continue;
        if (RANGED_MOBS.includes(e.name)) { if (armed && e.position.distanceTo(me) < 11 && Math.abs(e.position.y - me.y) < 3) return true; }
        else if (arrivesSoon(bot, e)) return true;
    }
    return false;
}
export function walkersToShoot(bot) {
    const arrows = bot.inventory.items().filter(i => i.name.includes('arrow')).reduce((sum, i) => sum + i.count, 0) + (bot.inventory.slots[45]?.name.includes('arrow') ? bot.inventory.slots[45].count : 0);
    if (arrows < 12) return [];
    const me = bot.entity.position;
    const rank = (e) => e.position.distanceTo(me) - (e.name === 'creeper' ? 100 : 0);
    return world.getNearbyEntities(bot, Infinity)
        .filter(e => e !== bot.entity && mc.isHostile(e) && !FLYERS.includes(e.name) && !ARCHERS.includes(e.name) && e.name !== 'enderman' && !farCube(bot, e) && entityAlive(bot, e)
            && e.position.distanceTo(me) <= SHOOT_WALKERS_TO && e.position.distanceTo(me) >= SHOOT_WALKERS_FROM && Math.abs(e.position.y - me.y) < 8
            && (RANGED_MOBS.includes(e.name) ? e.position.distanceTo(me) >= 11 || !hasMeleeWeapon(bot) : !arrivesSoon(bot, e))
            && clearShot(bot, aimPoint(e), true) && !!bowAim(bot, aimPoint(e)))
        .sort((a, b) => rank(a) - rank(b));
}

/**
 * (y2e) True when a creeper is on its way and can be shot, and the bot is whole enough to take an arrow for it:
 * the creeper comes before an archer then. An arrow costs a few hearts, and the creeper arriving costs the
 * ground the bot stands on, and the bot with no shield.
 */
export function creeperComing(bot) {
    return bot.health >= 12 && walkersToShoot(bot)[0]?.name === 'creeper';
}

/**
 * Shoots the ghasts and blazes in sight, the nearest first, until none is left in sight, the arrows are gone, or
 * something walks into sword reach. Between arrows it steps aside: a ghast's fireball flies straight at where the
 * bot stood when it was fired.
 * (y2e) With `walkers`, what walks at the bot is shot first, while it is still on its way (walkersToShoot).
 * Returns 'done', 'close', 'blocked', 'hurt' or 'interrupted'.
 */
export async function shootFlyers(bot, retreat_health = 0, walkers = false) {
    const began = Date.now();
    let side = 1, dry = 0;
    const stop = (outcome) => { bot.setControlState('left', false); bot.setControlState('right', false); return outcome; };
    pauseMode(bot, 'unstuck');
    while (Date.now() - began < 90000) {
        if (bot.interrupt_code) return stop('interrupted');
        if (!hasBow(bot)) return stop('blocked');
        if (retreat_health && bot.health < retreat_health) return stop('hurt');
        if (world.getNearestEntityWhere(bot, e => e.name === 'creeper', 6.5)) return stop('close');
        if (world.getNearestEntityWhere(bot, e => mc.isHostile(e) && !FLYERS.includes(e.name), 5)) return stop('close');
        // (y2e) what will be here before the next arrow is met with the sword in hand
        if (walkers && walkerArrives(bot)) { await weaponInHand(bot); return stop('close'); }
        // (y2e) an archer that has the bot in sight is answered from behind the shield, not with the back to it
        if (walkers && archersInSight(bot, 32).length && !creeperComing(bot)) return stop('close');
        const target = (walkers ? walkersToShoot(bot)[0] : null) ?? flyersInSight(bot, 56)[0];
        if (!target) return stop('done');
        if (!bowAim(bot, aimPoint(target))) {
            // out of the bow's reach: wait a moment for it to come nearer, and give up if it does not
            if (++dry > 10) return stop('blocked');
            await new Promise(resolve => setTimeout(resolve, 500));
            continue;
        }
        dry = 0;
        await shootArrow(bot, target);
        // a short step to one side, when there is ground to step on
        const yaw = bot.entity.yaw + side * Math.PI / 2;
        const to = bot.entity.position.offset(-Math.sin(yaw) * 1.5, 0, -Math.cos(yaw) * 1.5);
        if (safeToStand(bot, to.floored().offset(0.5, 0, 0.5))) {
            const key = side > 0 ? 'left' : 'right';
            bot.setControlState(key, true);
            await new Promise(resolve => setTimeout(resolve, 350));
            bot.setControlState(key, false);
        }
        side = -side;
    }
    return stop('done');
}

// ---- eating to heal ----
/** True when eating now would bring health back: hurt, not full, and something good to eat. */
export function shouldEatToHeal(bot) {
    return bot.health <= 12 && bot.food < 18 && !!foodItem(bot);
}

/** Eats until the stomach is full enough for health to come back, or the food is gone. Whatever is wasted. */
export async function eatToHeal(bot) {
    for (let i = 0; i < 4 && bot.food < 18 && !bot.interrupt_code; i++)
        if (!await eatNow(bot)) return false;
    return true;
}

/** The archers that have a clear line to the bot, and so can shoot it and be shot, nearest first. */
export function archersInSight(bot, range = 40) {
    const me = bot.entity.position;
    return world.getNearbyEntities(bot, Infinity)
        .filter(e => ARCHERS.includes(e.name) && e.isValid !== false && e.position.distanceTo(me) <= range && clearShot(bot, headPoint(e), true))
        .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
}

/**
 * Where a shield should face to have every one of the archers in front of it: the middle of the arc they are spread
 * over. `spread` is half that arc in radians: a shield stops what comes from less than a quarter turn off its facing.
 */
function shieldFacing(bot, archers) {
    const me = bot.entity.position;
    const bearings = archers.map(e => Math.atan2(e.position.x - me.x, e.position.z - me.z)).sort((a, b) => a - b);
    let gap = -1, mid = 0;
    for (let i = 0; i < bearings.length; i++) {
        const a = bearings[i], b = i + 1 < bearings.length ? bearings[i + 1] : bearings[0] + 2 * Math.PI;
        if (b - a > gap) { gap = b - a; mid = (a + b) / 2; }
    }
    const centre = mid + Math.PI;
    const dir = new Vec3(Math.sin(centre), 0, Math.cos(centre));
    return { dir, yaw: Math.atan2(-dir.x, -dir.z), spread: (2 * Math.PI - gap) / 2 };
}

/**
 * Fights the archers in sight with the bow from behind the shield. A skeleton shoots one second after it starts to
 * draw, and the draw shows on it, so the bot knows when the next arrow is due. It keeps the shield up, facing so that
 * every archer is in front of it (backing off until they are), and draws its own bow only in the gaps, letting go part
 * drawn when an arrow is due. Without a shield it just shoots.
 * Returns 'done' (no archer in sight any more), 'close' (something came into sword reach), 'blocked' or 'interrupted'.
 */
async function archerDuel(bot, wanted = null, range = 40, retreat_health = 0, allow_reposition = true) {
    const GUARD = 500; // ms a raised shield takes to start stopping arrows, and a little for the trip to the server
    const shield = shieldInOffhand(bot);
    const seen = new Map();
    const bad_targets = new Set(); // archers whose shots from this spot keep missing or hitting obstacles
    let health = bot.health, face_was = null, last_eat = 0;
    let hand = 'none', draw_start = 0, last_shot = Date.now(), target = null, shots = 0, draws_seen = 0;
    let target_shots = 0, target_misses = 0, last_shot_target = null;
    const onHurt = (e) => {
        if (e && (e === target || e === last_shot_target)) target_misses = 0;
    };
    bot.on('entityHurt', onHurt);
    const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    const lower = () => { if (hand !== 'none') { bot.deactivateItem(); hand = 'none'; } };
    const finish = (outcome) => {
        bot.off('entityHurt', onHurt);
        lower();
        bot.in_duel = false;
        bot.setControlState('back', false);
        return outcome;
    };
    try {
        const bow_item = bot.inventory.items().find(i => i.name === 'bow');
        if (!bow_item) return finish('blocked');
        if (bot.heldItem?.name !== 'bow') await bot.equip(bow_item, 'hand');
        pauseMode(bot, 'unstuck'); // standing behind a shield is not being stuck
        bot.in_duel = shield; // self_preservation does not run from arrows a shield is stopping
        while (true) {
            if (bot.interrupt_code) return finish('interrupted');
            if (!hasBow(bot)) return finish('blocked');
            if (retreat_health && !shield && bot.health < retreat_health) return finish('hurt');
            const now = Date.now();
            const me = bot.entity.position;
            const archers = archersInSight(bot, range);
            if (!archers.length) return finish('done');
            // what walks up is the sword's business, and sooner so than an archer: a creeper at 5 blocks is too late
            if (world.getNearestEntityWhere(bot, e => e.name === 'creeper', 6.5)) return finish('close');
            if (hasMeleeWeapon(bot) && (world.getNearestEntityWhere(bot, e => mc.isHostile(e), 5)
                || world.getNearestEntityWhere(bot, e => mc.isHostile(e) && !ARCHERS.includes(e.name), 8)
                || world.getNearestEntityWhere(bot, e => (WALKERS[e.name] ?? 0) >= 2 && mc.isHostile(e) && arrivesSoon(bot, e), 16))) return finish('close'); // (y2e) 8 blocks is a second and a half of a vindicator
            if (now - last_shot > 20000) return finish('blocked');

            // when the next arrow is due, in ms from now
            const waited = now - last_shot;
            const hold_range = bot.health > 10 && waited > 3000 ? (waited > 6000 ? 10 : 15) : 22;
            let due = Infinity;
            for (const e of archers) {
                let s = seen.get(e.id);
                const seen_before = !!s;
                if (!s) seen.set(e.id, s = { drawing: false, draw_start: 0, shot_at: 0, from: e.position.clone(), from_t: now, vel: new Vec3(0, 0, 0) });
                const drawing = !!((e.metadata?.[8] ?? 0) & 1);
                const first = !seen_before;
                // one already drawing when first seen may be about to let go
                if (drawing && !s.drawing) { s.draw_start = first ? now - 700 : now; draws_seen++; }
                if (!drawing && s.drawing) s.shot_at = now;
                s.drawing = drawing;
                if (now - s.from_t >= 300) {
                    s.vel = e.position.minus(s.from).scaled(50 / (now - s.from_t)); // blocks a tick
                    s.vel.y = 0;
                    s.from = e.position.clone(); s.from_t = now;
                }
                const flight = e.position.distanceTo(me) / 1.6 * 50;
                let t = drawing ? s.draw_start + 1000 + flight - now : 1000 + flight;
                if (now < s.shot_at + flight + 150) t = 0; // its arrow is in the air
                // arrows from far off mostly miss: they do not hold the bow back. with many archers there may never
                // be a gap between all their arrows, so a bot in good health that has waited takes its shot under
                // the far ones' fire, and later under all but the nearest's: behind the shield for ever wins nothing
                if (e.position.distanceTo(me) <= hold_range) due = Math.min(due, Math.max(0, t));
            }
            health = bot.health;
            if (!shield) due = Infinity;
            const face = shieldFacing(bot, archers);

            // hurt, with few archers left near: eating costs an arrow or two and gives back more than that
            if (hand !== 'draw' && bot.health <= 10 && bot.food < 20 && now - last_eat > 10000 && foodItem(bot)
                && archers.filter(e => e.position.distanceTo(me) <= 22).length <= 2) {
                lower();
                bot.setControlState('back', false);
                await eatNow(bot);
                last_eat = Date.now();
                const bow = bot.inventory.items().find(i => i.name === 'bow');
                if (bow && bot.heldItem?.name !== 'bow') await bot.equip(bow, 'hand');
                health = bot.health;
                continue;
            }
            face_was = face;

            if (hand === 'draw') {
                const held = now - draw_start;
                const t = Math.max(0, held - 50) / 1000;
                const speed = 3 * Math.min(1, (t * t + 2 * t) / 3);
                let aim = null;
                if (entityAlive(bot, target) && speed > 0.3) {
                    const point = duelPoint(bot, target);
                    aim = bowAim(bot, point, speed);
                    const vel = seen.get(target.id)?.vel;
                    if (aim && vel) aim = bowAim(bot, point.plus(vel.scaled(aim.ticks)), speed) ?? aim;
                }
                if (aim) await bot.look(aim.yaw, aim.pitch, true);
                if (held >= 1100 || due <= GUARD || !entityAlive(bot, target)) {
                    bot.deactivateItem(); hand = 'none';
                    if (aim) {
                        shots++; last_shot = now;
                        // only count full-power shots toward miss detection; interrupted partial draws under fire are expected
                        if (target && held >= 800) {
                            last_shot_target = target;
                            target_shots++;
                            target_misses++;
                            if (allow_reposition && (target_misses >= 5 || target_shots >= 10)) {
                                bad_targets.add(target.id);
                                target = null;
                                target_shots = 0;
                                target_misses = 0;
                            }
                        }
                    }
                    await sleep(50);
                    if (shield) { await bot.look(face.yaw, 0, true); bot.activateItem(true); hand = 'shield'; }
                    continue;
                }
            }
            else {
                // with archers to more than one side, back off until the shield has them all in front of it
                const uncovered = shield && face.spread > 1.2;
                const room = uncovered && safeToStand(bot, me.minus(face.dir.scaled(0.8))) && safeToStand(bot, me.minus(face.dir.scaled(0.4)));
                if (room && due > 450) {
                    lower();
                    await bot.look(face.yaw, 0, true);
                    bot.setControlState('back', true);
                }
                else {
                    bot.setControlState('back', false);
                    let hittable = archers.filter(e => !bad_targets.has(e.id) && canHitWithBow(bot, duelPoint(bot, e), 3, true));
                    if (!hittable.length) {
                        if (allow_reposition) return finish('reposition');
                        // nowhere better to reposition: fall back to any bowAim target instead of dropping the shield in a loop
                        hittable = archers.filter(e => bowAim(bot, duelPoint(bot, e)));
                    }
                    if (!target || !hittable.includes(target)) {
                        target = wanted && hittable.includes(wanted) ? wanted : hittable[0] ?? null;
                        target_shots = 0;
                        target_misses = 0;
                    }
                    if (target && !room && due - GUARD >= 500 && bowAim(bot, duelPoint(bot, target))) {
                        lower();
                        bot.activateItem();
                        hand = 'draw'; draw_start = Date.now();
                    }
                    else if (shield) {
                        await bot.look(face.yaw, 0, true);
                        if (hand !== 'shield') { bot.activateItem(true); hand = 'shield'; }
                    }
                }
            }
            await sleep(50);
        }
    } catch (err) {
        console.log('archerDuel error:', err?.message ?? err);
        return finish(bot.interrupt_code ? 'interrupted' : 'blocked');
    }
}

export async function fightArchers(bot, stay = false) {
    /**
     * Fight the skeletons that have the bot in sight, with the bow and from behind the shield if there is one.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @returns {Promise<boolean>} true if no archer is left in sight.
     **/
    pauseMode(bot, 'self_defense');
    pauseMode(bot, 'aggression');
    pauseMode(bot, 'cowardice');
    const outcome = await duelRounds(bot, null, stay);
    if (outcome === 'done') log(bot, 'Dealt with the archers in sight.');
    return outcome === 'done';
}

/**
 * archerDuel, and when it has nobody left in sight or shots are blocked by ceiling/obstacles, steps to a spot with a
 * clear arc (moving closer when shots missed or arc was obstructed). Returns 'done' when there is none left,
 * 'no_shot' when one is left that no spot near has a line to, or what archerDuel returned when it did not finish.
 */
async function duelRounds(bot, wanted = null, stay = false) {
    const tried = new Set(); // spots that looked to have a line and had none: each is gone to once
    let allow_reposition = !stay;
    for (let round = 0; round < 16; round++) {
        const outcome = await archerDuel(bot, wanted, 40, 0, allow_reposition);
        if (bot.interrupt_code) return 'interrupted';
        if (outcome !== 'done' && outcome !== 'reposition') return outcome;
        // (z1) for a bot that is not to go after its enemies: it shoots from where it stands, and what it has no
        // line to from there is left
        if (stay) return archersInSight(bot, 40).length ? 'no_shot' : 'done';
        const me = bot.entity.position;
        const hidden = wanted && entityAlive(bot, wanted) ? wanted : world.getNearbyEntities(bot, Infinity)
            .filter(e => ARCHERS.includes(e.name) && e.isValid !== false && e.position.distanceTo(me) <= 44)
            .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
        if (!hidden) return 'done';
        const cur_dist = me.distanceTo(hidden.position);
        const closer = outcome === 'reposition';
        let spot = null, best_score = Infinity;
        let advance = null, advance_dist = cur_dist - 2.5;
        for (let dx = -10; dx <= 10; dx++) {
            for (let dz = -10; dz <= 10; dz++) {
                if (dx === 0 && dz === 0) continue;
                for (const dy of [0, 1, -1]) {
                    const pos = new Vec3(Math.floor(me.x) + dx + 0.5, Math.floor(me.y) + dy, Math.floor(me.z) + dz + 0.5);
                    if (tried.has(`${pos.x},${pos.y},${pos.z}`) || !safeToStand(bot, pos)) continue;
                    const dist_to_target = pos.distanceTo(hidden.position);
                    const dist_from_me = pos.distanceTo(me);
                    // track a closer safe spot as fallback when the target is too far / under a low ceiling
                    if (dist_to_target < advance_dist) {
                        advance_dist = dist_to_target;
                        advance = pos;
                    }
                    if (!clearShot(bot, headPoint(hidden), true, pos)) continue;
                    if (!canHitWithBow(bot, headPoint(hidden), 3, true, pos)) continue;
                    if (closer && dist_to_target > cur_dist - 1.5 && dist_from_me < 3) continue;
                    const score = closer ? dist_to_target + dist_from_me * 0.25 : dist_from_me;
                    if (score < best_score) { best_score = score; spot = pos; }
                    break;
                }
            }
        }
        if (!spot) spot = advance;
        if (!spot) {
            // if we're stuck on a small platform with archers still in sight, fight from here rather than dropping shield
            if (closer && allow_reposition && archersInSight(bot, 40).length > 0) {
                allow_reposition = false;
                continue;
            }
            return 'no_shot';
        }
        allow_reposition = true;
        tried.add(`${spot.x},${spot.y},${spot.z}`);
        const movements = new pf.Movements(bot);
        movements.canDig = false; movements.allow1by1towers = false; movements.scafoldingBlocks = [];
        bot.pathfinder.setMovements(movements);
        // the walk is called off when the archer is gone or the bot is no longer where it set out from (moved by
        // the server, or dead and back at its spawn point): the spot was worked out for that place
        let walking = true;
        const walk = bot.pathfinder.goto(new pf.goals.GoalNear(spot.x, spot.y, spot.z, 1)).catch(() => {/* no way there */}).then(() => { walking = false; });
        const walk_start = Date.now();
        while (walking && Date.now() - walk_start < 4500 && !bot.interrupt_code && entityAlive(bot, hidden)
            && bot.entity.position.distanceTo(me) < 16 && Math.abs(bot.entity.position.y - me.y) < 3) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (walking) { bot.pathfinder.stop(); await Promise.race([walk, new Promise(resolve => setTimeout(resolve, 500))]); }
        if (bot.entity.position.distanceTo(me) >= 16 || Math.abs(bot.entity.position.y - me.y) >= 3) return 'interrupted';
        if (!archersInSight(bot).length) await new Promise(resolve => setTimeout(resolve, 400));
    }
    return 'no_shot';
}

// ---- melee fighting --------------------------------------------------------------------------------------------

const RANGED_MOBS = ['skeleton', 'stray', 'bogged', 'pillager', 'blaze', 'ghast', 'witch', 'drowned'];
const RUSH_FROM = 20;           // an archer is rushed under direct control from this far, with no shield
const RUSH_WEAVE_OUTSIDE = 5;   // further than this from it, the rush slants to one side and the other
const RUSH_WEAVE_MS = 900;
const SPRINT_OUTSIDE = 3.6;     // the last blocks into any melee are sprinted down to this distance
const CHASE_FROM = 12;          // (y1b) an animal that can do no harm is run at under direct control from this far

/** Milliseconds between swings that hit at full strength with what is held. */
function swingCooldown(bot) {
    const name = bot.heldItem?.name ?? '';
    if (name.includes('sword')) return 650;
    if (name.includes('pickaxe')) return 850;
    if (name.includes('axe')) return name.includes('wooden') || name.includes('stone') ? 1270 : 1130;
    if (name.includes('shovel') || name.includes('hoe')) return 1020;
    if (name.includes('trident') || name.includes('mace')) return 950;
    return 270; // a fist
}

/** True when the bot could stand at a spot: floor under it, nothing solid or harmful in it. */
function safeToStand(bot, pos) {
    const below = queryBlock(bot, pos.offset(0, -1, 0)), feet = queryBlock(bot, pos), head = queryBlock(bot, pos.offset(0, 1, 0));
    if (!below || !feet || !head) return false;
    if (below.boundingBox !== 'block' || /magma|campfire|cactus/.test(below.name)) return false;
    for (const b of [feet, head]) {
        if (b.boundingBox === 'block') return false;
        if (/lava|water|fire|cactus|berry|wither_rose|powder_snow|cobweb/.test(b.name)) return false;
    }
    return true;
}

/** True when the bot can walk straight to the entity over level safe ground and hit it on the way. */
function clearWalk(bot, entity) {
    const from = bot.entity.position, to = entity.position;
    if (Math.abs(to.y - from.y) > 1.2) return false;
    const delta = to.minus(from);
    const steps = Math.max(1, Math.ceil(delta.norm() / 0.5));
    for (let i = 1; i < steps; i++) {
        const p = from.plus(delta.scaled(i / steps));
        p.y = from.y + 0.01;
        if (!safeToStand(bot, p)) return false;
    }
    return true;
}

/** True when nothing solid is on the straight line between two points. Unloaded blocks count as nothing. */
function clearLine(bot, from, to) {
    const delta = to.minus(from);
    const steps = Math.ceil(delta.norm() / 0.45);
    for (let i = 1; i < steps; i++) {
        const p = from.plus(delta.scaled(i / steps));
        const block = queryBlock(bot, p);
        if (block && block.boundingBox === 'block') return false;
        if (!block && unknownUnseen(bot, p)) return false;
    }
    return true;
}

/** True when the archer has a line from its eyes to someone standing at the spot (feet position). */
function archerSees(bot, archer, spot) {
    const eye = archer.position.offset(0, (archer.height ?? 1.9) * 0.85, 0);
    return clearLine(bot, eye, spot.offset(0, 1.5, 0)) || clearLine(bot, eye, spot.offset(0, 0.4, 0));
}

/** The nearest mob that shoots and has a line to the bot within the range, or null. except: one to leave out. */
export function archerInSight(bot, range = 16, except = null) {
    const me = bot.entity.position;
    let best = null, best_dist = range;
    for (const e of world.getNearbyEntities(bot, Infinity)) {
        if (e === except || !RANGED_MOBS.includes(e.name) || !mc.isHostile(e) || aloft(bot, e)) continue; // (y1a) not a ghast in the air
        const d = e.position.distanceTo(me);
        if (d >= best_dist || !archerSees(bot, e, me)) continue;
        best = e; best_dist = d;
    }
    return best;
}

/**
 * (y2a) True when something that shoots has the bot in sight and there is nowhere within a few blocks to stand out
 * of sight of all that shoot: then getting away is a run across the open, shot at all the way, and no better than
 * going on with what the bot was doing. Kept for a second: it is asked on every update of a mode.
 */
export function nowhereToHide(bot, radius = 8) {
    const now = Date.now();
    if (bot._no_cover && now - bot._no_cover.at < 1000) return bot._no_cover.value;
    const me = bot.entity.position;
    const shooters = world.getNearbyEntities(bot, Infinity).filter(e => RANGED_MOBS.includes(e.name) && e.isValid !== false && mc.isHostile(e) && e.position.distanceTo(me) < 40);
    let value = shooters.some(e => archerSees(bot, e, me));
    if (value) {
        const feet = me.floored();
        search: for (let r = 1; r <= radius; r++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
            if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
            for (const dy of [0, 1, -1, -2]) {
                const spot = new Vec3(feet.x + dx + 0.5, feet.y + dy, feet.z + dz + 0.5);
                if (!safeToStand(bot, spot)) continue;
                if (!shooters.some(e => archerSees(bot, e, spot))) { value = false; break search; }
                break;
            }
        }
    }
    bot._no_cover = { at: now, value };
    return value;
}

/**
 * True when fighting this enemy with what the bot has is a losing trade: with no sword or axe, an archer takes
 * twenty blows while it shoots, and a creeper has to be hit from inside its blast.
 */
export function outmatched(bot, enemy) {
    if (!enemy || hasMeleeWeapon(bot)) return false;
    if (enemy.name === 'creeper') return !shieldInOffhand(bot);
    if (hasBow(bot)) return false;
    // and whatever else is fought with fists in an archer's sight is fought under its arrows
    return RANGED_MOBS.includes(enemy.name) || !!archerInSight(bot, 16);
}

// ---- too many to fight on the ground: up a pillar, and fight from the top ----
// What walks and hits, and how much one of them counts for. Three blocks up none of them reaches the bot, and
// the ones that crowd the foot of the pillar are within its reach. Nothing here climbs, shoots, blows up or
// stands taller than two blocks: against those a pillar is a place to be hit on.
const WALKERS = { zombie: 0.75, husk: 0.75, zombie_villager: 0.75, zombified_piglin: 1, piglin: 1.5, piglin_brute: 3, hoglin: 2, zoglin: 2, wither_skeleton: 2, vindicator: 2 };
const ARMOUR = { leather: [1, 3, 2, 1], golden: [2, 5, 3, 1], chainmail: [2, 5, 4, 1], copper: [2, 4, 3, 1], iron: [2, 6, 5, 2], diamond: [3, 8, 6, 3], netherite: [3, 8, 6, 3], turtle: [2, 0, 0, 0] };

export function armourPoints(bot) {
    let points = 0;
    for (let slot = 5; slot <= 8; slot++) {
        const name = bot.inventory.slots[slot]?.name;
        if (name) points += ARMOUR[name.split('_')[0]]?.[slot - 5] ?? 0;
    }
    return points;
}

/** The hostile mobs within range: how much the walkers among them count for, and whether there is anything else. */
export function packThreat(bot, range = 12) {
    const me = bot.entity.position;
    const near = world.getNearbyEntities(bot, Infinity).filter(e => e !== bot.entity && e.isValid !== false && mc.isHostile(e)
        && e.position.distanceTo(me) <= range + (WALKERS[e.name] >= 1.5 ? 4 : 0) && Math.abs(e.position.y - me.y) < 6); // (y2a) the fast ones from further: a piglin covers 12 blocks in the time three blocks take to place
    let threat = 0, other = false;
    for (const e of near) {
        const weight = WALKERS[e.name];
        if (!weight || e.heldItem?.name === 'crossbow') other = true;
        else threat += weight;
    }
    return { threat, other, near };
}

function onPillar(bot) {
    const under = bot.entity.position.floored().offset(0, -1, 0);
    const open = (pos) => { const b = queryBlock(bot, pos); return !!b && b.boundingBox !== 'block'; };
    return [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([x, z]) => open(under.offset(x, 0, z)) && open(under.offset(x, -1, z)) && open(under.offset(x, -2, z)));
}

/** True when the walkers closing in are more than the bot should fight on the ground, and it can build up. */
export function shouldTower(bot) {
    if (!bot.entity.onGround || bot.entity.isInWater) return false;
    const { threat, other } = packThreat(bot, 12);
    if (other || threat < 3 || (threat < 4.5 && armourPoints(bot) >= 12)) return false;
    if (onPillar(bot)) return true;
    if (new pf.Movements(bot).countScaffoldingItems() < 3) return false;
    const feet = bot.entity.position.floored();
    for (let dy = 0; dy <= 5; dy++) {
        const block = queryBlock(bot, feet.offset(0, dy, 0));
        if (!block || block.boundingBox === 'block' || /lava|fire|water/.test(block.name)) return false;
    }
    return true;
}

/**
 * Builds three blocks up under itself and fights what comes to the foot of the pillar from the top, until
 * nothing hostile is near. Returns 'done', 'failed' (never got up), 'fell', 'hurt' (something reaches or shoots
 * the bot up there) or 'interrupted'.
 */
export async function towerFight(bot) {
    const base = bot.entity.position.floored();
    pauseMode(bot, 'unstuck');
    if (!onPillar(bot)) {
        const movements = new pf.Movements(bot);
        movements.canDig = false;
        movements.allowParkour = false;
        movements.allowSprinting = false;
        bot.pathfinder.setMovements(movements);
        try {
            await Promise.race([
                bot.pathfinder.goto(new pf.goals.GoalBlock(base.x, base.y + 3, base.z)),
                new Promise((resolve, reject) => setTimeout(() => reject(new Error('slow')), 6000)),
            ]);
        } catch (err) {
            bot.pathfinder.setGoal(null);
        }
        if (bot.entity.position.y < base.y + 2.9) {
            log(bot, 'Could not build up out of reach.');
            return 'failed';
        }
        log(bot, 'Built up out of reach, fighting from the top.');
    }
    const top = bot.entity.position.y;
    await equipHighestAttack(bot);
    const cooldown = bot.heldItem?.name?.endsWith('_axe') ? 1050 : 650;
    const began = Date.now();
    let quiet_since = 0, last_swing = 0, last_health = bot.health, hits = 0, last_eat = 0;
    while (Date.now() - began < 90000) {
        if (bot.interrupt_code) return 'interrupted';
        if (bot.entity.position.y < top - 0.5) return 'fell';
        const now = Date.now();
        if (bot.health < last_health - 0.5) hits++;
        last_health = bot.health;
        if (hits >= 2) return 'hurt';
        const { near } = packThreat(bot, 10);
        if (near.length === 0) {
            if (!quiet_since) quiet_since = now;
            if (now - quiet_since > 3000) { log(bot, 'Nothing left around the pillar.'); return 'done'; }
        } else quiet_since = 0;
        const eye = bot.entity.position.offset(0, 1.62, 0);
        const reach = (e) => e.position.offset(0, e.height ?? 1.8, 0).distanceTo(eye);
        const target = near.filter(e => reach(e) <= 3.8).sort((a, b) => reach(a) - reach(b))[0];
        if (target && now - last_swing >= cooldown) {
            await bot.lookAt(target.position.offset(0, (target.height ?? 1.8) * 0.9, 0), true);
            try { bot.attack(target); } catch (err) { /* gone */ }
            last_swing = now;
        } else if (!target && now - last_eat > 3000 && shouldEatToHeal(bot)) {
            await eatNow(bot);
            await equipHighestAttack(bot);
            last_eat = Date.now();
        }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    return 'done';
}

function shieldInOffhand(bot) {
    if (bot.supportFeature('doesntHaveOffHandSlot')) return false;
    const item = bot.inventory.slots[bot.getEquipmentDestSlot('off-hand')];
    return !!item && item.name.includes('shield');
}

/**
 * Fights with what is in hand until pick() gives no more enemies. Far or awkward enemies are walked to with the
 * pathfinder. Close ones are fought under direct control: the bot faces its enemy, keeps it at the far end of its own
 * reach (further than most monsters can hit from), steps back over ground it has checked when the enemy closes in,
 * and swings only when the weapon has recovered, since a swing before that does a fraction of the damage.
 * Returns 'done', 'interrupted' or 'hurt' (health under retreat_health).
 */
const BAD_FOOD = ['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'chicken'];

/** Something in the inventory that is good to eat, or null. */
function foodItem(bot) {
    const foods = bot.registry?.foodsByName ?? {};
    return (bot.inventory?.items?.() ?? []).find(i => foods[i.name] && !BAD_FOOD.includes(i.name)) ?? null;
}

/** Eats once, then takes the weapon in hand again. Health only comes back with a nearly full stomach. */
async function eatNow(bot) {
    const food = foodItem(bot);
    if (!food) return false;
    try {
        await bot.equip(food, 'hand');
        await bot.consume();
    } catch (err) {/* hit while eating, or the item is gone */}
    await equipHighestAttack(bot);
    return true;
}

/**
 * (from m5c) The archer near the bot whose next arrow is due soonest, and in how many ms that is. A skeleton
 * shoots a second after it starts to draw, and the draw shows on it. Call it every tick of a fight: it keeps what it
 * saw of each archer on the bot.
 */
function nextArrow(bot, range = 16) {
    const seen = bot._archer_seen ?? (bot._archer_seen = new Map());
    const now = Date.now(), me = bot.entity.position;
    let nearest = null;
    // the two nearest, in sight or not: with more than two the bot would never come out from behind its shield
    const archers = world.getNearbyEntities(bot, Infinity)
        .filter(e => ARCHERS.includes(e.name) && e.isValid !== false && e.position.distanceTo(me) <= range)
        .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me)).slice(0, 2);
    for (const e of archers) {
        let s = seen.get(e.id);
        const fresh = !s || now - s.at > 300; // not watched lately: a draw seen now may be nearly done
        if (!s) seen.set(e.id, s = { drawing: false, draw_start: 0, shot_at: 0, at: now });
        const drawing = !!((e.metadata?.[8] ?? 0) & 1);
        if (drawing && (!s.drawing || fresh)) s.draw_start = fresh ? now - 700 : now;
        if (!drawing && s.drawing && !fresh) s.shot_at = now;
        s.drawing = drawing; s.at = now;
        const flight = e.position.distanceTo(me) / 1.6 * 50;
        let due = drawing ? s.draw_start + 1000 + flight - now : 1000 + flight;
        if (now < s.shot_at + flight + 150) due = 0; // its arrow is in the air
        due = Math.max(0, due);
        if (!nearest || due < nearest.due) nearest = { archer: e, due };
    }
    return nearest;
}

/** (from m5c) The pathfinder leaves the block it built with in the hand, and a swing with a block is a swing with a fist. */
async function weaponInHand(bot) {
    const held = bot.heldItem?.name ?? '';
    if (/sword|_axe/.test(held) || !hasMeleeWeapon(bot) || bot.targetDigBlock || bot.pathfinder.isBuilding()) return;
    try { await equipHighestAttack(bot); } catch (err) {/* the hand is busy: next swing */}
}

async function meleeFight(bot, pick, retreat_health = 0) {
    let last_eat = 0;
    let last_swing = bot._last_swing ?? 0;
    let following = null, shield_up = false, last_pos = bot.entity.position.clone(), stuck_since = 0;
    const lowerShield = () => { if (shield_up) { bot.deactivateItem(); shield_up = false; } };
    const release = () => {
        for (const c of ['forward', 'back', 'left', 'right', 'jump', 'sprint']) bot.setControlState(c, false);
    };
    const finish = (outcome) => {
        release(); lowerShield();
        bot.shielding_creeper = false;
        if (following) { bot.pathfinder.setGoal(null); following = null; }
        return outcome;
    };
    try {
        while (true) {
            if (bot.interrupt_code) return finish('interrupted');
            if (retreat_health && bot.health < retreat_health) return finish('hurt');
            const target = pick();
            if (!target) return finish('done');
            const me = bot.entity.position;
            const dist = Math.hypot(target.position.x - me.x, target.position.z - me.z);
            const dy = target.position.y - me.y;
            const ranged = RANGED_MOBS.includes(target.name);
            // (y1b) an animal that never hits back: no spacing to hold, nothing to back off from
            const harmless = mc.isHarmless(target);
            const now = Date.now();
            bot.shielding_creeper = false;

            // eat in the gaps of a fight: hungry with the enemy still far off, or hurt with it just out of reach
            // never in an archer's sight: a meal is 1.6 s standing still, which is two arrows
            if (bot.food < 20 && now - last_eat > 2500 && ((bot.food <= 17 && dist > 7) || (bot.health <= 9 && dist > 4.5)) && foodItem(bot) && !archerInSight(bot, 24)) {
                release(); lowerShield();
                if (following) { bot.pathfinder.setGoal(null); following = null; }
                await eatNow(bot);
                last_eat = Date.now();
                continue;
            }

            // a creeper is not fought with a shield in the other hand: it is faced with the shield up until it has
            // blown itself up, which the shield takes whole. hitting it means standing in its blast with the shield down
            // (y2e) that is for a fuse the bot can not get away from: no room behind, or lit for most of a second and
            // the creeper still within 5 blocks (the fuse burns a second and a half).
            // Otherwise a creeper is fought with a shield as without one, below: hit and stepped back from. Standing
            // behind the shield until it blew up left a crater every time, and the creeper was never killed
            const fuse_lit = target.name === 'creeper' && (target.metadata?.[16] ?? -1) > 0;
            if (!fuse_lit) target.lit_since = null;
            else target.lit_since ??= now;
            const room_behind = () => {
                const away = new Vec3(me.x - target.position.x, 0, me.z - target.position.z);
                const length = away.norm();
                if (length < 0.1) return false;
                return safeToStand(bot, me.plus(away.scaled(0.7 / length))) && safeToStand(bot, me.plus(away.scaled(1.4 / length)));
            };
            if (target.name === 'creeper' && dist <= 5 && Math.abs(dy) <= 2 && shieldInOffhand(bot) && fuse_lit && (now - target.lit_since > 800 || !room_behind())) {
                if (following) { bot.pathfinder.setGoal(null); following = null; }
                release();
                bot.shielding_creeper = true;
                await bot.lookAt(target.position.offset(0, (target.height ?? 1.7) * 0.8, 0), true);
                if (!shield_up) { bot.activateItem(true); shield_up = true; }
                // it only lights its fuse within 3 blocks, so step up to one that hangs back
                bot.setControlState('forward', dist > 3.2 && safeToStand(bot, me.plus(new Vec3(-Math.sin(bot.entity.yaw), 0, -Math.cos(bot.entity.yaw)).scaled(0.8))));
                last_pos = me.clone();
                await new Promise(resolve => setTimeout(resolve, 50));
                continue;
            }

            // without a shield a creeper is hit and stepped back from. its fuse is lit within 3 blocks, burns a
            // second and a half, and goes out past 7: so with the fuse lit the bot backs off until it is out, and
            // between swings it stands off beyond 4 blocks, coming in only for the blow
            if (target.name === 'creeper' && Math.abs(dy) <= 3) { // (y2e) with a shield too
                lowerShield();
                const lit = (target.metadata?.[16] ?? -1) > 0;
                const waiting = last_swing > 0 && now - last_swing < swingCooldown(bot) - 200;
                if ((lit && dist < 7.5) || (waiting && dist < 4.2)) {
                    if (following) { bot.pathfinder.setGoal(null); following = null; }
                    await bot.lookAt(target.position.offset(0, (target.height ?? 1.7) * 0.8, 0), true);
                    const yaw = bot.entity.yaw;
                    const ahead = new Vec3(-Math.sin(yaw), 0, -Math.cos(yaw));
                    const side = new Vec3(-ahead.z, 0, ahead.x);
                    const can = (dir) => safeToStand(bot, me.plus(dir.scaled(0.7))) && safeToStand(bot, me.plus(dir.scaled(1.4)));
                    const back = can(ahead.scaled(-1));
                    const right = !back && can(side), left = !back && !right && can(side.scaled(-1));
                    bot.setControlState('forward', false); bot.setControlState('sprint', false); bot.setControlState('jump', false);
                    bot.setControlState('back', back); bot.setControlState('right', right); bot.setControlState('left', left);
                    // nowhere to go: the only thing left is to kill it before it goes off
                    if (dist <= 3.1 && now - last_swing >= swingCooldown(bot) && (!lit || (!back && !right && !left))) {
                        await weaponInHand(bot);
                        bot.attack(target);
                        last_swing = bot._last_swing = Date.now();
                    }
                    last_pos = me.clone();
                    await new Promise(resolve => setTimeout(resolve, 50));
                    continue;
                }
            }

            // (from m5c) an arrow is about to be let go at the bot from near: it is faced with the shield up until it
            // has come. the shield is not held up otherwise: behind it the bot walks at a crawl, and the pathfinder
            // does not face the archer
            const arrow = shieldInOffhand(bot) ? nextArrow(bot) : null;
            // with a walker in the bot's face as well, the shield is turned between the two so that it stops both; when
            // they are to opposite sides the walker is fought on and the arrow taken: standing still lets the rest in
            let shield_look = arrow ? headPoint(arrow.archer) : null;
            const walker = arrow ? world.getNearestEntityWhere(bot, e => mc.isHostile(e) && !ARCHERS.includes(e.name) && e.name !== 'creeper', 3.5) : null;
            if (walker) {
                const a = Math.atan2(arrow.archer.position.x - me.x, arrow.archer.position.z - me.z);
                let turn = Math.atan2(walker.position.x - me.x, walker.position.z - me.z) - a;
                while (turn > Math.PI) turn -= 2 * Math.PI;
                while (turn < -Math.PI) turn += 2 * Math.PI;
                if (Math.abs(turn) > 2.4) shield_look = null;
                else shield_look = me.offset(Math.sin(a + turn / 2) * 3, 1.6, Math.cos(a + turn / 2) * 3);
            }
            if (arrow && shield_look && arrow.due <= 700) {
                if (following) { bot.pathfinder.setGoal(null); following = null; }
                release();
                await bot.lookAt(shield_look, true);
                if (!shield_up) { bot.activateItem(true); shield_up = true; }
                last_pos = me.clone();
                await new Promise(resolve => setTimeout(resolve, 50));
                continue;
            }

            // with nothing to stop an arrow, speed is the only defence against an archer: it is rushed under direct
            // control from as far as the ground between is open, not walked up to
            const exposed = ranged && !shieldInOffhand(bot);
            if (dist > (exposed ? RUSH_FROM : harmless ? CHASE_FROM : 5) || !clearWalk(bot, target)) {
                // too far or no straight way: let the pathfinder bring the bot in. swing anyway when something is in reach
                // (y1b) the keys are let go once, when the pathfinder takes over, and are its own from then on. They
                // used to be let go on every pass of this loop, 20 times a second and between two physics ticks: the
                // pathfinder pressed forward after a tick, this let it go before the next, and the bot moved on the
                // few ticks the two fell out of step, at under a block a second
                if (following !== target) {
                    release();
                    bot.pathfinder.setMovements(new pf.Movements(bot));
                    bot.pathfinder.setGoal(new pf.goals.GoalFollow(target, 2), true);
                    following = target;
                }
                lowerShield();
                if (dist <= 3.2 && Math.abs(dy) <= 2.5 && now - last_swing >= swingCooldown(bot)) {
                    await weaponInHand(bot);
                    await bot.lookAt(target.position.offset(0, (target.height ?? 1.8) * 0.8, 0), true);
                    bot.attack(target);
                    last_swing = bot._last_swing = Date.now();
                }
            }
            else {
                if (following) { bot.pathfinder.setGoal(null); following = null; }
                lowerShield();
                await bot.lookAt(target.position.offset(0, (target.height ?? 1.8) * 0.8, 0), true);
                // hold the enemy between 2.4 and 2.9 blocks: inside the bot's reach of 3, outside a zombie's
                const yaw = bot.entity.yaw;
                const ahead = new Vec3(-Math.sin(yaw), 0, -Math.cos(yaw));
                const side = new Vec3(-ahead.z, 0, ahead.x);
                const can = (dir, d) => safeToStand(bot, me.plus(dir.scaled(d))) ;
                let forward = false, back = false, left = false, right = false, sprint = false;
                if (exposed) {
                    // an archer backs off from whoever comes close and does not hit back by hand, so there is no
                    // spacing to hold: stay on it. far off, run in at a slant that changes side, since it shoots at
                    // where the bot is. close, with a second archer in sight, get behind the one being fought
                    forward = dist > 1.8 && can(ahead, 0.8);
                    sprint = dist > 3.2;
                    let want = 0; // 1 is to the bot's right
                    if (dist > RUSH_WEAVE_OUTSIDE) want = Math.floor(now / RUSH_WEAVE_MS) % 2 ? 1 : -1;
                    else {
                        const other = archerInSight(bot, 24, target);
                        if (other) {
                            const away = target.position.minus(other.position); away.y = 0;
                            if (away.norm() > 0.5) {
                                const shadow = target.position.plus(away.normalize().scaled(2.2));
                                const across = shadow.minus(me).dot(side);
                                if (Math.abs(across) > 0.4) want = across > 0 ? 1 : -1;
                            }
                        }
                    }
                    if (want > 0) right = can(side, 0.8);
                    else if (want < 0) left = can(side.scaled(-1), 0.8);
                }
                else if (harmless) {
                    // (y1b) run it down and stay on it: an animal that is hit bolts, faster than a walk, and comes
                    // to a stop a few blocks on. The sprint is let go inside reach, since a blow struck at a
                    // sprint throws it twice as far
                    forward = dist > 1.7 && can(ahead, 0.8);
                    sprint = dist > 2.8;
                }
                else if (dist > 2.9) { forward = can(ahead, 0.8); sprint = dist > SPRINT_OUTSIDE; }
                else if (dist < 2.4) {
                    if (can(ahead.scaled(-1), 0.7) && can(ahead.scaled(-1), 1.4)) back = true;
                    else if (can(side, 0.7) && can(side, 1.4)) right = true;         // side is to the bot's right
                    else if (can(side.scaled(-1), 0.7) && can(side.scaled(-1), 1.4)) left = true;
                }
                bot.setControlState('forward', forward); bot.setControlState('back', back);
                bot.setControlState('left', left); bot.setControlState('right', right);
                bot.setControlState('sprint', sprint && forward);
                // hop over a low step in the way
                const moved = me.distanceTo(last_pos) > 0.05;
                if (forward && !moved) { if (!stuck_since) stuck_since = now; } else stuck_since = 0;
                bot.setControlState('jump', !!(forward && stuck_since && now - stuck_since > 250));
                if (dist <= 3.1 && now - last_swing >= swingCooldown(bot)) {
                    await weaponInHand(bot);
                    bot.attack(target);
                    last_swing = bot._last_swing = Date.now();
                }
            }
            last_pos = me.clone();
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    } catch (err) {
        console.log('meleeFight error:', err?.message ?? err);
        return finish(bot.interrupt_code ? 'interrupted' : 'done');
    }
}

function archersAbout(bot, range = 36) {
    const me = bot.entity.position;
    return world.getNearbyEntities(bot, Infinity)
        .filter(e => ARCHERS.includes(e.name) && e.isValid !== false && e.position.distanceTo(me) <= range);
}

/**
 * The nearest spot the bot could stand on where no archer has a line to it, nor to the cells beside it (archers move,
 * and so does a bot that fights). Looks up to `radius` blocks to each side, up to 2 up and 8 down. Null when there is none.
 */
function coverSpot(bot, archers, radius = 16) {
    const me = bot.entity.position.floored();
    const around = [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3]];
    const seen = (pos) => archers.some(e => e.position.distanceTo(pos) <= 24 && around.some(([ax, az]) => clearShot(bot, headPoint(e).offset(ax, 0, az), true, pos)));
    let best = null, best_cost = Infinity;
    for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) for (let dy = 2; dy >= -8; dy--) {
        const pos = new Vec3(me.x + dx + 0.5, me.y + dy, me.z + dz + 0.5);
        const cost = Math.hypot(dx, dz) + (dy > 0 ? dy * 3 : -dy * 0.5);
        if (cost >= best_cost || !safeToStand(bot, pos)) continue;
        if (seen(pos)) continue;
        let open = 0;
        for (const [sx, sz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (seen(pos.offset(sx, 0, sz))) open++;
        if (open > 0) continue;
        best = pos; best_cost = cost;
    }
    return best;
}

/**
 * Goes to the nearest spot out of every archer's sight, for a fight with what comes after the bot there. A drop of up
 * to 7 blocks is taken on the way: it costs less than the arrows do.
 * @returns {Promise<boolean>} true when the bot is out of their sight.
 */
async function takeCover(bot) {
    const archers = archersAbout(bot);
    const spot = coverSpot(bot, archers);
    if (!spot) return false;
    const movements = new pf.Movements(bot);
    movements.canDig = false; movements.allow1by1towers = false; movements.scafoldingBlocks = [];
    movements.maxDropDown = 7;
    bot.pathfinder.setMovements(movements);
    let timer = null;
    try {
        await Promise.race([
            bot.pathfinder.goto(new pf.goals.GoalBlock(Math.floor(spot.x), Math.floor(spot.y), Math.floor(spot.z))),
            new Promise(resolve => { timer = setTimeout(resolve, 9000); }),
        ]);
    } catch (err) {/* no way there */}
    clearTimeout(timer);
    bot.pathfinder.setGoal(null);
    const hidden = archersInSight(bot, 22).length === 0;
    if (hidden) bot._cover = bot.entity.position.clone();
    return hidden;
}


export async function attackNearest(bot, mobType, kill=true, entity=null) {
    assertActionOwner(bot);
    /**
     * Attack mob of the given type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} mobType, the type of mob to attack.
     * @param {boolean} kill, whether or not to continue attacking until the mob is dead. Defaults to true.
     * @param {Entity} entity, the one mob to attack. Defaults to the nearest of the type.
     * @returns {Promise<boolean>} true if the mob was attacked, false if the mob type was not found.
     * @example
     * await skills.attackNearest(bot, "zombie", true);
     **/
    // Checked before anything is paused: a model that leaves the type out shouldn't turn off a reflex.
    if (typeof mobType !== 'string' || mobType.trim() === '') {
        log(bot, 'Please provide a mob type to attack.');
        return false;
    }
    pauseMode(bot, 'cowardice');
    // a baby piglin is never the one picked: it does no harm
    const mob = entity ?? world.getNearbyEntities(bot, hasBow(bot) ? 48 : 40).find(entity => entity.name === mobType && !mc.isBabyPiglin(entity));
    if (mob) {
        // a neutral mob that is attacked on purpose is an enemy from here on, so the fight is seen through
        mc.noteAggro(mob, 60000);
        return await attackEntity(bot, mob, kill);
    }
    log(bot, 'Could not find any '+mobType+' to attack.');
    return false;
}

export async function attackEntity(bot, entity, kill=true) {
    assertActionOwner(bot);
    /**
     * Attack mob of the given type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {Entity} entity, the entity to attack.
     * @returns {Promise<boolean>} true if the entity was attacked, false if interrupted, or if the bot lost
     *   sight of it before it saw it die
     * @example
     * await skills.attackEntity(bot, entity);
     **/

    let pos = entity.position;
    await equipHighestAttack(bot);

    if (!kill) {
        if (bot.entity.position.distanceTo(pos) > 5) {
            console.log('moving to mob...');
            await goToPosition(bot, pos.x, pos.y, pos.z);
        }
        console.log('attacking mob...');
        await bot.attack(entity);
        return true;
    }

    pauseMode(bot, 'self_defense');
    pauseMode(bot, 'aggression');
    // Ranged and flying targets, and bots without the pvp plugin, use the direct combat helpers. A plain melee
    // kill keeps the pvp plugin loop CE pinned its sight/death semantics and tests on.
    const ranged_target = hasBow(bot) && !(mc.isHarmless(entity) && hasMeleeWeapon(bot))
        && (ARCHERS.includes(entity.name) || FLYERS.includes(entity.name) || aloft(bot, entity) || !hasMeleeWeapon(bot));
    if (ranged_target) {
        const melee = hasMeleeWeapon(bot);
        if (ARCHERS.includes(entity.name)) {
            const duel = await duelRounds(bot, entity);
            if (duel === 'interrupted' || bot.interrupt_code) return false;
            if (!entityAlive(bot, entity)) {
                log(bot, `Successfully killed ${entity.name}.`);
                return true;
            }
            let no_way = false;
            if (duel !== 'close') {
                const goal = new pf.goals.GoalNear(entity.position.x, entity.position.y, entity.position.z, 2);
                try { no_way = (await bot.pathfinder.getPathTo(new pf.Movements(bot), goal, 800)).status === 'noPath'; } catch (err) { /* as if there were a way */ }
            }
            if (no_way) {
                log(bot, `Could not get a shot at the ${entity.name}, and there is no way to it.`);
                return false;
            }
        }
        const reachable = melee && await world.isClearPath(bot, entity);
        const outcome = await shootUntilDead(bot, entity, reachable ? 7 : 0, !melee);
        if (outcome === 'interrupted') return false;
        if (outcome === 'dead') {
            log(bot, `Successfully killed ${entity.name}.`);
            if (mc.isHarmless(entity) && !world.getNearestEntityWhere(bot, e => mc.isHostile(e) && !mc.isHarmless(e), 16)) {
                await goToPosition(bot, entity.position.x, entity.position.y, entity.position.z, 2);
                if (!bot.interrupt_code) await pickupNearbyItems(bot);
            }
            return true;
        }
        if (!melee) {
            log(bot, `Could not get a shot at the ${entity.name}.`);
            return false;
        }
        await equipHighestAttack(bot);
    }

    if (!bot.pvp?.attack) {
        // No pvp plugin: fight directly with the melee helper.
        const pick = () => {
            const creeper = world.getNearestEntityWhere(bot, e => e.name === 'creeper' && Math.abs(e.position.y - bot.entity.position.y) < 3, 6);
            if (creeper) return creeper;
            const near = world.getNearestEntityWhere(bot, e => mc.isHostile(e) && Math.abs(e.position.y - bot.entity.position.y) < 2.5, 4.5);
            if (near) return near;
            const archer = archersInSight(bot, 10).find(e => Math.abs(e.position.y - bot.entity.position.y) < 3);
            if (archer) return archer;
            return entityAlive(bot, entity) && bot.entity.position.distanceTo(entity.position) < 48 ? entity : null;
        };
        const outcome = await meleeFight(bot, pick, 0);
        if (outcome !== 'done' || bot.interrupt_code) return false;
        log(bot, `Successfully killed ${entity.username || entity.name}.`);
        if (!world.getNearestEntityWhere(bot, e => mc.isHostile(e) && !mc.isHarmless(e), 10)) {
            await pickupNearbyItems(bot);
        }
        return true;
    }

    // Whether the bot knows of the mob (null when it doesn't), and if so whether it is the live mob in view
    // (true) or a stand-in for one that just slipped out of view (false). By id: a provider may hand out a
    // stand-in.
    const inView = () => {
        const known = world.getNearbyEntities(bot, 24).find(e => e.id === entity.id);
        return known === undefined ? null : known === bot.entities[entity.id];
    };
    let seen = inView() === true;
    bot.pvp.attack(entity);
    for (let now = inView(); now !== null; now = inView()) {
        seen = now;
        await new Promise(resolve => setTimeout(resolve, 1000));
        if (bot.interrupt_code) {
            await bot.pvp.stop();
            return false;
        }
    }
    // The fight ends here either way, so the bot doesn't go on chasing a mob it can't see.
    await bot.pvp.stop();
    const name = entity.username || entity.name; // a player by name, not as "player"
    // Killed: the server stopped tracking it while the bot was watching. Still tracked, or gone while out
    // of view (or out of range), it may well be alive.
    if (!seen || bot.entities[entity.id]) {
        log(bot, `Lost sight of ${name}; it may still be alive.`);
        return false;
    }
    log(bot, `Successfully killed ${name}.`);
    await pickupNearbyItems(bot);
    return true;
}

export async function defendSelf(bot, range=9, retreat_health=0) {
    assertActionOwner(bot);
    /**
     * Defend yourself from all nearby hostile mobs until there are no more.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} range, the range to look for mobs. Defaults to 8.
     * @param {number} retreat_health, stop fighting if health, out of 20, drops below this. Defaults to 0, which fights to the end.
     * @returns {Promise<boolean>} true if the bot found any enemies and has killed them, false if no entities were found.
     * @example
     * await skills.defendSelf(bot);
     * **/
    pauseMode(bot, 'self_defense');
    pauseMode(bot, 'aggression');
    pauseMode(bot, 'cowardice');
    let attacked = false;
    // CE leaves creepers to the self-defense reflex's retreat; far cubes are ignored unless they hurt the bot.
    const shouldFight = entity => mc.isHostile(entity) && entity.name !== 'creeper' && !farCube(bot, entity);
    let enemy = world.getNearestEntityWhere(bot, shouldFight, range);
    while (enemy) {
        if (retreat_health && bot.health < retreat_health) {
            await bot.pvp?.stop?.();
            log(bot, `Stopped fighting the ${enemy.name} at ${Math.round(bot.health)} health, too hurt to go on.`);
            return false;
        }
        await equipHighestAttack(bot);
        if (bot.entity.position.distanceTo(enemy.position) >= 4 && enemy.name !== 'phantom') {
            try {
                bot.pathfinder.setMovements(new pf.Movements(bot));
                await bot.pathfinder.goto(new pf.goals.GoalFollow(enemy, 3.5), true);
            } catch (err) {/* might error if entity dies, ignore */}
        }
        if (bot.entity.position.distanceTo(enemy.position) <= 2) {
            try {
                bot.pathfinder.setMovements(new pf.Movements(bot));
                let inverted_goal = new pf.goals.GoalInvert(new pf.goals.GoalFollow(enemy, 2));
                await bot.pathfinder.goto(inverted_goal, true);
            } catch (err) {/* might error if entity dies, ignore */}
        }
        bot.pvp.attack(enemy);
        attacked = true;
        await new Promise(resolve => setTimeout(resolve, 500));
        enemy = world.getNearestEntityWhere(bot, shouldFight, range);
        if (bot.interrupt_code) {
            await bot.pvp.stop();
            return false;
        }
    }
    await bot.pvp?.stop?.();
    if (attacked)
        log(bot, `Successfully defended self.`);
    else
        log(bot, `No enemies nearby to defend self from.`);
    return attacked;
}




function reserveBlocks(bot, names, minutes = 5) {
    /**
     * Keep these items out of the pathfinder's building blocks for a while: the bot is collecting them, or
     * looking for them. Asked for again, the time starts again. Kinds of one thing (logs) are kept together.
     **/
    if (!bot.reserved_blocks) bot.reserved_blocks = new Map();
    const until = Date.now() + minutes * 60000;
    const items = bot.registry?.itemsArray ?? [];
    for (const name of names) {
        bot.reserved_blocks.set(name, until);
        const family = name.match(/_(log|stem|planks)$/)?.[0];
        if (!family) continue;
        for (const item of items)
            if (item.name.endsWith(family)) bot.reserved_blocks.set(item.name, until);
    }
}

/**
 * Fills a hole the bot just dug, at once and without walking: against whichever block beside the hole is solid.
 * @returns {Promise<boolean>} true if the hole is filled.
 */
async function plugHole(bot, position, item) {
    for (const face of [new Vec3(0, 1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, -1, 0)]) {
        const against = bot.blockAt(position.minus(face));
        if (!against || against.boundingBox !== 'block') continue;
        if (await placeAgainst(bot, against, face, item)) return true;
    }
    return bot.blockAt(position)?.boundingBox === 'block';
}

/**
 * Puts a block against one face of another, from where the bot stands, without walking.
 * @returns {Promise<boolean>} true if there is a solid block there now.
 */
async function placeAgainst(bot, against, face, item) {
    const cell = against.position.plus(face);
    const feet = bot.entity.position.floored();
    const on_bot = cell.x === feet.x && cell.z === feet.z && (cell.y === feet.y || cell.y === feet.y + 1);
    if (item && !on_bot) {
        try {
            await bot.equip(item, 'hand');
            await bot.placeBlock(against, face);
        } catch (err) { /* refused, out of reach from here, or could not hold the block */ }
    }
    return bot.blockAt(cell)?.boundingBox === 'block';
}

export async function collectBlockResult(bot, blockType, num=1, exclude=null) {
    assertActionOwner(bot);
    const normalized = mc.normalizeMinecraftName(blockType);
    const names = blockTypes(normalized);
    reserveBlocks(bot, names);
    const movements = new pf.Movements(bot);
    movements.dontCreateFlow = true;
    let result;
    try {
        result = await collectBlocks(bot, normalized, num, {
            find: predicate => world.getNearestBlocksWhere(bot, block => predicate(block) &&
                (!block.position || movements.safeToBreak(block) || block.name === 'obsidian'), 64, 128)
                .filter(block => predicate(block) && (movements.safeToBreak(block) || block.name === 'obsidian')),
            // A plant's drops land where the bot can walk. Digging for them would dig through the farmland and the
            // young crops beside it, so only a solid block's drops may be dug for.
            pickup: target => pickupNearbyItems(bot, target?.boundingBox !== 'empty'),
            afterBreak: () => autoLight(bot),
            liquid: block => useToolOnBlock(bot, 'bucket', block), exclude,
        });
    } finally {
        reserveBlocks(bot, names, 1);
    }
    log(bot, result.text);
    return result;
}

export async function collectBlock(bot, blockType, num=1, exclude=null) {
    assertActionOwner(bot);
    /**
     * Collect nearby blocks with the correct tool and pick up their drops.
     * @param {MinecraftBot} bot, reference to the Minecraft bot.
     * @param {string} blockType, block type to collect.
     * @param {number} num, number of blocks to collect. Defaults to 1.
     * @param {list} exclude, optional positions to exclude.
     * @returns {Promise<boolean>} true when at least partial progress was made.
     * @example
     * await skills.collectBlock(bot, "oak_log", 3);
     **/
    const result = await collectBlockResult(bot, blockType, num, exclude);
    return result.status === 'ok' || result.status === 'partial';
}


// The goal for fetching a dropped item: be close enough to pick it up, not in the item's own cell.
//
// A player picks an item up from about a block away. The pickup box is the player's own, one block wider on
// each side and half a block taller and deeper. So any cell in the 3 by 3 columns round the item will do, at
// the item's own height or one block below it: one below covers an item at rest on the lip of the hole its ore
// left. One block above it will not do, since the box reaches only half a block under the feet, so an item in
// a pit beside the bot still means stepping down into the pit. Two blocks below it will do for an item lying on
// a full block: the box reaches half a block over the bot's head, so an item on top of a wall two blocks high
// is picked up from the wall's foot.
//
// GoalFollow keeps track of the item if it slides, and plans again once it has moved more than a block.
const OVER_HEAD = 2.2;   // how far over the bot's feet an item may lie and be picked up: a little under the box's top
class GoalPickUp extends pf.goals.GoalFollow {
    constructor(item, previousApproach, inLiquid = () => false) {
        super(item, 1);
        this.previousApproach = previousApproach;
        this.inLiquid = inLiquid;
    }

    isEnd(node) {
        // Once an approach stalls, try a different column around the drop.
        if (node.x === this.previousApproach?.x && node.z === this.previousApproach?.z) return false;
        if (Math.abs(this.x - node.x) > 1 || Math.abs(this.z - node.z) > 1) return false;
        const below = this.y - node.y; // how far the bot's feet are under the item's cell
        // An item lying on a block lower than a full one (farmland, a slab, a path) is in the cell under the
        // feet of a bot standing beside it, and still within reach: the pickup box goes half a block below the
        // feet.
        const atTheFeet = below === -1 && node.y - this.entity.position.y <= 0.5;
        const overHead = below === 2 && this.entity.position.y - node.y <= OVER_HEAD;
        if (below !== 0 && below !== 1 && !atTheFeet && !overHead) return false;
        // Standing in water ends the walk only for an item that is in water itself: one lying beside the water
        // is fetched from the bank.
        return !this.inLiquid(node) || this.inLiquid(this.entity.position.floored());
    }
}

// Walks the last half step to an item the bot stands next to but can't quite reach.
//
// "Next to" is counted in whole cells, but neither the bot nor the item has to be in the middle of its cell. An
// item that slid to the back of a notch in a wall can sit just out of reach of a bot stopped at the near edge of
// the cell beside it. A player walks on into the wall; so does the bot, for a moment, looking at the item.
// It sneaks while it does, which keeps it from stepping off an edge, and a wall simply stops it.
async function stepToward(bot, item, maxMs = 800) {
    await bot.lookAt(item.position.offset(0, 0.1, 0), true);
    bot.setControlState('sneak', true);
    bot.setControlState('forward', true);
    try {
        const until = Date.now() + maxMs;
        while (Date.now() < until && bot.entities[item.id] && !bot.interrupt_code) {
            const dx = item.position.x - bot.entity.position.x, dz = item.position.z - bot.entity.position.z;
            if (dx * dx + dz * dz < 0.25) break; // on top of it: nowhere further to go
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    } finally {
        bot.setControlState('forward', false);
        bot.setControlState('sneak', false);
    }
}

// What a step taken in water adds to the cost of a pick-up walk, in steps on dry ground.
const WADING_COST = 4;

// The items each bot's pickup could not get to (behind glass, in lava, across a gap), by entity id, with when it
// gave up on them. They are left alone for a while: every caller (the item-collecting mode, a stay, following)
// would otherwise send the bot at the same item again a second later.
const UNREACHED_FOR_MS = 120000;
const unreachedItems = new WeakMap();

function gaveUpOn(bot, item) {
    const at = unreachedItems.get(bot)?.get(item.id);
    return at !== undefined && Date.now() - at < UNREACHED_FOR_MS;
}

function rememberUnreached(bot, ids) {
    let unreached = unreachedItems.get(bot);
    if (!unreached) unreachedItems.set(bot, unreached = new Map());
    const now = Date.now();
    for (const [id, at] of unreached) if (now - at >= UNREACHED_FOR_MS) unreached.delete(id);
    for (const id of ids) unreached.set(id, now);
}

export async function pickupNearbyItems(bot, allowDig=false) {
    assertActionOwner(bot);
    /**
     * Pick up nearby dropped items with bounded navigation and cancellation.
     * @param {MinecraftBot} bot, reference to the Minecraft bot.
     * @param {boolean} allowDig, allow digging or placing blocks to reach an item that walking can't get close to. Defaults to false.
     * @returns {Promise<boolean>} whether any item pickup was attempted.
     * @example
     * await skills.pickupNearbyItems(bot);
     **/
    const previous = bot.pathfinder.movements;
    // The first try for each item only walks: no digging, no placing. Most drops lie within a step or two,
    // and changing the world to fetch one (a block placed to climb onto a ledge, a hole dug under it) is
    // work nobody asked for. The second try may dig and place, and only when the caller allows it.
    const walking = new pf.Movements(bot);
    walking.canDig = false;
    walking.scafoldingBlocks = [];
    walking.allow1by1towers = false;
    const digging = new pf.Movements(bot);
    digging.canDig = true;
    digging.allow1by1towers = false;
    // Each step taken in water costs a pick-up walk a few steps on dry ground, so it goes round a pond to an
    // item on the far bank, and still swims to one out in the water.
    walking.liquidCost = WADING_COST;
    digging.liquidCost = WADING_COST;
    const inLiquid = cell => Boolean(bot.pathfinder.movements?.getBlock?.(cell, 0, 0, 0)?.liquid);
    let pickedUp = 0;
    const restore = () => { if (previous) bot.pathfinder.setMovements(previous); };
    const unregister = onActionCleanup(bot, restore);
    try {
        // The block update can arrive before the drop entity; do not leave immediately.
        await new Promise(resolve => setTimeout(resolve, 350));
        const deadline = Date.now() + 7000;
        const attempts = new Map();
        const approaches = new Map();
        while (Date.now() < deadline && !bot.interrupt_code) {
            assertActionOwner(bot);
            const nearest = world.getNearestEntityWhere(bot, entity => entity.name === 'item' &&
                (attempts.get(entity.id) || 0) < 2 && !gaveUpOn(bot, entity), 8);
            if (!nearest) break;
            const tries = attempts.get(nearest.id) || 0;
            attempts.set(nearest.id, tries + 1);
            bot.pathfinder.setMovements(tries > 0 && allowDig ? digging : walking);
            try {
                await cancellable(bot, () => bot.pathfinder.goto(new GoalPickUp(nearest, approaches.get(nearest.id), inLiquid)),
                    3000, () => bot.pathfinder.setGoal(null));
                await new Promise(resolve => setTimeout(resolve, 400));
                if (bot.entities[nearest.id]) {
                    approaches.set(nearest.id, bot.entity.position.floored());
                    await stepToward(bot, nearest);
                    await new Promise(resolve => setTimeout(resolve, 250));
                }
                if (!bot.entities[nearest.id]) pickedUp++;
            } catch (error) {
                if (bot.interrupt_code) break;
            }
        }
        // What was tried and is still lying there could not be reached. An item whose try was cut short by an
        // interrupt may yet be reachable.
        if (!bot.interrupt_code) rememberUnreached(bot, [...attempts.keys()].filter(id => bot.entities[id]));
    } finally {
        unregister();
        if (!actionContext(bot)?.signal.aborted) restore();
    }
    log(bot, `Picked up ${pickedUp} item entities.`);
    return true;
}


export async function breakBlockAt(bot, x, y, z) {
    assertActionOwner(bot);
    /**
     * Break the block at the given position. Will use the bot's equipped item.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} x, the x coordinate of the block to break.
     * @param {number} y, the y coordinate of the block to break.
     * @param {number} z, the z coordinate of the block to break.
     * @returns {Promise<boolean>} true if the block was broken, false otherwise.
     * @example
     * let position = world.getPosition(bot);
     * await skills.breakBlockAt(bot, position.x, position.y - 1, position.x);
     **/
    if (x == null || y == null || z == null) throw new Error('Invalid position to break block at.');
    let block = bot.blockAt(Vec3(x, y, z));
    if (!block) {
        log(bot, `Block at x:${x}, y:${y}, z:${z} is not loaded or visible.`);
        return false;
    }
    if (block.name !== 'air' && block.name !== 'water' && block.name !== 'lava') {
        if (block.diggable === false || (typeof block.hardness === 'number' && block.hardness < 0)) {
            log(bot, `Cannot break ${block.name} at x:${x}, y:${y}, z:${z}: it is unbreakable.`);
            return false;
        }
        if (modeIsOn(bot, 'cheat')) {
            if (useDelay) { await new Promise(resolve => setTimeout(resolve, blockPlaceDelay)); }
            let msg = '/setblock ' + Math.floor(x) + ' ' + Math.floor(y) + ' ' + Math.floor(z) + ' air';
            bot.chat(msg);
            log(bot, `Used /setblock to break block at ${x}, ${y}, ${z}.`);
            return true;
        }

        if (bot.entity.position.distanceTo(block.position) > 4.5) {
            let pos = block.position;
            let movements = new pf.Movements(bot);
            movements.canPlaceOn = false;
            movements.allow1by1towers = false;
            bot.pathfinder.setMovements(movements);
            await goToGoal(bot, new pf.goals.GoalNear(pos.x, pos.y, pos.z, 4));
        }
        if (bot.game.gameMode !== 'creative') {
            await bot.tool.equipForBlock(block);
            const itemId = bot.heldItem ? bot.heldItem.type : null;
            if (!block.canHarvest(itemId)) {
                log(bot, `Don't have right tools to break ${block.name}.`);
                return false;
            }
        }
        await bot.collectBlock?.landFirst?.(block);
        await bot.dig(block, true);
        log(bot, `Broke ${block.name} at x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)}.`);
    }
    else {
        log(bot, `Skipping block at x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)} because it is ${block.name}.`);
        return false;
    }
    return true;
}


// A torch, sign, banner, head or coral fan placed against a wall becomes its
// wall variant: oak_sign -> oak_wall_sign, soul_torch -> soul_wall_torch,
// oak_hanging_sign -> oak_wall_hanging_sign, tube_coral_fan -> tube_coral_wall_fan.
const wallVariant = name => name?.replace(/(^|_)(torch|hanging_sign|sign|banner|skull|head|fan)$/, '$1wall_$2');

export const placementMatches = (actual, expected) => actual === expected ||
    (actual === 'grass_block' && expected === 'dirt') ||
    (actual != null && actual !== expected && actual === wallVariant(expected));

export async function placeBlock(bot, blockType, x, y, z, placeOn='bottom', dontCheat=false, desiredProperties={}) {
    assertActionOwner(bot);
    /**
     * Place the given block type at the given position. It will build off from any adjacent blocks. Will fail if there is a block in the way or nothing to build off of.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} blockType, the type of block to place, which can be a block or item name.
     * @param {number} x, the x coordinate of the block to place.
     * @param {number} y, the y coordinate of the block to place.
     * @param {number} z, the z coordinate of the block to place.
     * @param {string} placeOn, the preferred side of the block to place on. Can be 'top', 'bottom', 'north', 'south', 'east', 'west', or 'side'. Defaults to bottom. Will place on first available side if not possible.
     * @param {boolean} dontCheat, overrides cheat mode to place the block normally. Defaults to false.
     * @returns {Promise<boolean>} true if the block was placed, false otherwise.
     * @example
     * let p = world.getPosition(bot);
     * await skills.placeBlock(bot, "oak_log", p.x + 2, p.y, p.x);
     * await skills.placeBlock(bot, "torch", p.x + 1, p.y, p.x, 'side');
     **/
    blockType = mc.normalizeMinecraftName(blockType);
    const target_dest = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));

    if (blockType === 'air') {
        log(bot, `Placing air (removing block) at ${target_dest}.`);
        return await breakBlockAt(bot, x, y, z);
    }

    if (modeIsOn(bot, 'cheat') && !dontCheat) {
        // The inventory holds redstone; /setblock places redstone_wire.
        if (bot.restrict_to_inventory) {
            let block = bot.inventory.findInventoryItem(mc.placingItemName(blockType));
            if (!block) {
                log(bot, `Cannot place ${blockType}, you are restricted to your current inventory.`);
                return false;
            }
        }
        blockType = mc.placedBlockName(blockType);

        // invert the facing direction
        let face = placeOn === 'north' ? 'south' : placeOn === 'south' ? 'north' : placeOn === 'east' ? 'west' : 'east';
        if (blockType.includes('torch') && placeOn !== 'bottom') {
            // insert wall_ before torch
            blockType = blockType.replace('torch', 'wall_torch');
            if (placeOn !== 'side' && placeOn !== 'top') {
                blockType += `[facing=${face}]`;
            }
        }
        if (blockType.includes('button') || blockType === 'lever') {
            if (placeOn === 'top') {
                blockType += `[face=ceiling]`;
            }
            else if (placeOn === 'bottom') {
                blockType += `[face=floor]`;
            }
            else {
                blockType += `[facing=${face}]`;
            }
        }
        if (blockType === 'ladder' || blockType === 'repeater' || blockType === 'comparator') {
            blockType += `[facing=${face}]`;
        }
        if (blockType.includes('stairs')) {
            blockType += `[facing=${face}]`;
        }
        if (useDelay) { await new Promise(resolve => setTimeout(resolve, blockPlaceDelay)); }
        let msg = '/setblock ' + Math.floor(x) + ' ' + Math.floor(y) + ' ' + Math.floor(z) + ' ' + blockType;
        bot.chat(msg);
        if (blockType.endsWith('_door')) {
            if (useDelay) { await new Promise(resolve => setTimeout(resolve, blockPlaceDelay)); }
            bot.chat('/setblock ' + Math.floor(x) + ' ' + Math.floor(y+1) + ' ' + Math.floor(z) + ' ' + blockType + '[half=upper]');
        }
        if (blockType.endsWith('_bed')) {
            if (useDelay) { await new Promise(resolve => setTimeout(resolve, blockPlaceDelay)); }
            bot.chat('/setblock ' + Math.floor(x) + ' ' + Math.floor(y) + ' ' + Math.floor(z-1) + ' ' + blockType + '[part=head]');
        }
        log(bot, `Used /setblock to place ${blockType} at ${target_dest}.`);
        return true;
    }

    const targetBlock = bot.blockAt(target_dest);
    if (!targetBlock) {
        log(bot, `Cannot place ${blockType} at ${target_dest}: area is not loaded.`);
        return false;
    }
    // Placement describes the desired world state. An existing matching block
    // satisfies it without another item, click, or model recovery attempt.
    const desiredMatches = block => placementMatches(block?.name, blockType) && Object.entries(desiredProperties).every(([key, value]) => String(block.getProperties?.()[key]) === value);
    if (desiredMatches(targetBlock)) {
        log(bot, `${blockType} is already in place at ${target_dest}. No placement needed.`);
        return true;
    }

    let item_name = mc.placingItemName(blockType);
    let block_item = bot.inventory.findInventoryItem(item_name);
    if (!block_item && bot.game.gameMode === 'creative' && !bot.restrict_to_inventory) {
        await bot.creative.setInventorySlot(36, mc.makeItem(item_name, 1)); // 36 is first hotbar slot
        block_item = bot.inventory.findInventoryItem(item_name);
    }
    if (!block_item) {
        log(bot, `Don't have any ${item_name} to place.`);
        return false;
    }

    const empty_blocks = ['air', 'water', 'lava', 'grass', 'short_grass', 'tall_grass', 'snow', 'dead_bush', 'fern'];
    if (Object.keys(desiredProperties).length && blockType.endsWith('_stairs')) {
        const candidates = [new Vec3(0,-1,0), new Vec3(0,1,0), new Vec3(1,0,0), new Vec3(-1,0,0), new Vec3(0,0,1), new Vec3(0,0,-1)];
        const supported = candidates.some(d => {
            if (desiredProperties.half === 'top' && d.y < 0) return false;
            if (desiredProperties.half === 'bottom' && d.y > 0) return false;
            const block = bot.blockAt(target_dest.plus(d));
            return block && !empty_blocks.includes(block.name) && !block.name.includes('vine');
        });
        if (!supported) {
            log(bot, `Cannot place requested stair half at ${target_dest}: no suitable support block.`);
            return false;
        }
    }
    if (!empty_blocks.includes(targetBlock.name)) {
        log(bot, `${targetBlock.name} in the way at ${targetBlock.position}.`);
        const removed = await breakBlockAt(bot, x, y, z);
        if (!removed) {
            log(bot, `Cannot place ${blockType} at ${targetBlock.position}: block in the way.`);
            return false;
        }
        await new Promise(resolve => setTimeout(resolve, 200)); // wait for block to break
    }
    // get the buildoffblock and facevec based on whichever adjacent block is not empty
    let buildOffBlock = null;
    let faceVec = null;
    const dir_map = {
        'top': Vec3(0, 1, 0),
        'bottom': Vec3(0, -1, 0),
        'north': Vec3(0, 0, -1),
        'south': Vec3(0, 0, 1),
        'east': Vec3(1, 0, 0),
        'west': Vec3(-1, 0, 0),
    };
    let dirs = [];
    if (placeOn === 'side') {
        dirs.push(dir_map['north'], dir_map['south'], dir_map['east'], dir_map['west']);
    }
    else if (dir_map[placeOn] !== undefined) {
        dirs.push(dir_map[placeOn]);
    }
    else {
        dirs.push(dir_map['bottom']);
        log(bot, `Unknown placeOn value "${placeOn}". Defaulting to bottom.`);
    }
    const preferredDirs = new Set(dirs);
    dirs.push(...Object.values(dir_map).filter(d => !dirs.includes(d)));
    // A torch stands on a floor or hangs on a wall, never under a ceiling.
    if (item_name.endsWith('torch')) dirs = dirs.filter(d => d.y !== 1);

    // Favor the requested face first. Within each group of faces, use plain supports before clickable ones.
    let clickableSide = null;
    for (const d of dirs) {
        if (desiredProperties.half === 'top' && d.y < 0) continue;
        if (desiredProperties.half === 'bottom' && d.y > 0) continue;
        if (clickableSide && !preferredDirs.has(d) && clickableSide.preferred) break;
        const block = bot.blockAt(target_dest.plus(d));
        if (!block || empty_blocks.includes(block.name) || block.name.includes('vine')) continue;
        const side = { buildOffBlock: block, faceVec: new Vec3(-d.x, -d.y, -d.z) }; // invert
        if (!mc.actsWhenClicked(block.name)) {
            ({ buildOffBlock, faceVec } = side);
            break;
        }
        clickableSide ??= { ...side, preferred: preferredDirs.has(d) };
    }
    if (!buildOffBlock && clickableSide) ({ buildOffBlock, faceVec } = clickableSide);
    if (!buildOffBlock) {
        log(bot, `Cannot place ${blockType} at ${targetBlock.position}: nothing to place on.`);
        return false;
    }

    const pos = bot.entity.position;
    const pos_above = pos.plus(Vec3(0,1,0));
    const dont_move_for = ['torch', 'redstone_torch', 'redstone', 'lever', 'button', 'rail', 'detector_rail', 
        'powered_rail', 'activator_rail', 'tripwire_hook', 'tripwire', 'water_bucket', 'string'];
    if (!dont_move_for.includes(item_name) && (pos.distanceTo(targetBlock.position) < 1.1 || pos_above.distanceTo(targetBlock.position) < 1.1)) {
        // too close
        let goal = new pf.goals.GoalNear(targetBlock.position.x, targetBlock.position.y, targetBlock.position.z, 2);
        let inverted_goal = new pf.goals.GoalInvert(goal);
        bot.pathfinder.setMovements(new pf.Movements(bot));
        // With no way to step back, the block can't go in: say so like any other placement that can't be
        // made. A stop during the walk still stops the skill.
        try {
            await bot.pathfinder.goto(inverted_goal);
        } catch (err) {
            assertActionOwner(bot);
            log(bot, `Cannot place ${blockType} at ${targetBlock.position}: could not step back from the spot (${err.message}).`);
            return false;
        }
    }
    if (bot.entity.position.distanceTo(targetBlock.position) > 4.5) {
        // too far
        let pos = targetBlock.position;
        let movements = new pf.Movements(bot);
        bot.pathfinder.setMovements(movements);
        await goToGoal(bot, new pf.goals.GoalNear(pos.x, pos.y, pos.z, 4));
    }

    // will throw error if an entity is in the way, and sometimes even if the block was placed
    try {
        if (item_name.includes('bucket')) {
            if (!await useToolOnBlock(bot, item_name, buildOffBlock)) return false;
            log(bot, `Placed ${blockType} at ${target_dest}.`);
            return true;
        }
        else {
            await bot.equip(block_item, 'hand');
            const explicitStairs = Object.keys(desiredProperties).length && item_name.endsWith('_stairs');
            if (explicitStairs) {
                assertActionOwner(bot);
                const yaw = {north: 0, south: Math.PI, east: -Math.PI / 2, west: Math.PI / 2}[desiredProperties.facing];
                // Wait for the server-bound rotation before the placement packet.
                if (yaw !== undefined) await bot.look(yaw, 0, false);
                else await bot.lookAt(buildOffBlock.position.offset(0.5, 0.5, 0.5));
            } else await bot.lookAt(buildOffBlock.position.offset(0.5, 0.5, 0.5));
            // A click on a chest, a table, a door or a bed uses it rather than building off it, so the bot
            // sneaks for that click, as a player would. The sneak it had before is put back after: a bot
            // may be sneaking for a reason of its own.
            const wasSneaking = Boolean(bot.getControlState?.('sneak'));
            const sneak = !wasSneaking && mc.actsWhenClicked(buildOffBlock.name);
            try {
                if (sneak) {
                    bot.setControlState('sneak', true);
                    // The sneak reaches the server with the next tick; the click must come after it.
                    if (bot.waitForTicks) await bot.waitForTicks(1);
                    else await new Promise(resolve => setTimeout(resolve, 50));
                }
                assertActionOwner(bot);
                // Mineflayer's public placeBlock takes no options. Its internal
                // _placeBlockWithOptions is the only way to aim the click at the top
                // or bottom of the face (half) without turning the bot back toward the
                // block, which would undo the facing set above (forceLook: 'ignore').
                if (explicitStairs)
                    await bot._placeBlockWithOptions(buildOffBlock, faceVec, {forceLook:'ignore', half:desiredProperties.half, swingArm:'right'});
                else await bot.placeBlock(buildOffBlock, faceVec);
            } finally {
                if (sneak) bot.setControlState('sneak', false);
            }
            log(bot, `Placed ${blockType} at ${target_dest}.`);
            await new Promise(resolve => setTimeout(resolve, 200));
            return true;
        }
    } catch (err) {
        assertActionOwner(bot);
        if (desiredMatches(bot.blockAt(target_dest))) {
            log(bot, `Confirmed ${blockType} at ${target_dest} after placement feedback: ${err.message}.`);
            return true;
        }
        // a refusal can mean the item in hand is not really there, so check with the server before the next try
        await syncInventory(bot);
        const left = bot.inventory.findInventoryItem?.(item_name) ? '' : ` You have no ${item_name} left.`;
        log(bot, `Failed to place ${blockType} at ${target_dest}: ${err.message}.${left}`);
        return false;
    }
}

export async function equip(bot, itemName) {
    assertActionOwner(bot);
    /**
     * Equip the given item to the proper body part, like tools or armor.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item or block name to equip.
     * @returns {Promise<boolean>} true if the item was equipped, false otherwise.
     * @example
     * await skills.equip(bot, "iron_pickaxe");
     **/
    if (itemName === 'hand') {
        await bot.unequip('hand');
        log(bot, `Unequipped hand.`);
        return true;
    }
    let item = bot.inventory.slots.find(slot => slot && slot.name === itemName);
    if (!item) {
        if (bot.game.gameMode === "creative") {
            await bot.creative.setInventorySlot(36, mc.makeItem(itemName, 1));
            item = bot.inventory.findInventoryItem(itemName);
        }
        else {
            log(bot, `You do not have any ${itemName} to equip.`);
            return false;
        }
    }
    if (itemName.includes('leggings')) {
        await bot.equip(item, 'legs');
    }
    else if (itemName.includes('boots')) {
        await bot.equip(item, 'feet');
    }
    else if (itemName.includes('helmet')) {
        await bot.equip(item, 'head');
    }
    else if (itemName.includes('chestplate') || itemName.includes('elytra')) {
        await bot.equip(item, 'torso');
    }
    else if (itemName.includes('shield')) {
        await bot.equip(item, 'off-hand');
    }
    else {
        await bot.equip(item, 'hand');
    }
    log(bot, `Equipped ${itemName}.`);
    return true;
}

export async function discard(bot, itemName, num=-1) {
    assertActionOwner(bot);
    /**
     * Discard the given item.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item or block name to discard.
     * @param {number} num, the number of items to discard. Defaults to -1, which discards all items.
     * @returns {Promise<boolean>} true if the item was discarded, false otherwise.
     * @example
     * await skills.discard(bot, "oak_log");
     **/
    let discarded = 0;
    while (true) {
        let item = bot.inventory.findInventoryItem(itemName);
        if (!item) {
            break;
        }
        let to_discard = num === -1 ? item.count : Math.min(num - discarded, item.count);
        await bot.toss(item.type, null, to_discard);
        discarded += to_discard;
        if (num !== -1 && discarded >= num) {
            break;
        }
    }
    if (discarded === 0) {
        log(bot, `You do not have any ${itemName} to discard.`);
        return false;
    }
    log(bot, `Discarded ${discarded} ${itemName}.`);
    return true;
}

// The containers the chest skills use: chests, trapped chests and barrels all hold 27 stacks and open the same
// way. Only chests were searched for, so a bot standing by a barrel said there was no chest nearby.
const CHEST_BLOCKS = ['chest', 'trapped_chest', 'barrel'];
function nearestChest(bot) {
    return world.getNearestBlocks(bot, CHEST_BLOCKS, 32, 1)[0] ?? null;
}

export async function putInChest(bot, itemName, num=-1) {
    assertActionOwner(bot);
    /**
     * Put the given item in the nearest chest.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item or block name to put in the chest.
     * @param {number} num, the number of items to put in the chest. Defaults to -1, which puts all items.
     * @returns {Promise<boolean>} true if the item was put in the chest, false otherwise.
     * @example
     * await skills.putInChest(bot, "oak_log");
     **/
    let chest = nearestChest(bot);
    if (!chest) {
        log(bot, `Could not find a chest or barrel nearby.`);
        return false;
    }
    let item = bot.inventory.findInventoryItem(itemName);
    if (!item) {
        log(bot, `You do not have any ${itemName} to put in the chest.`);
        return false;
    }
    let to_put = num === -1 ? item.count : Math.min(num, item.count);
    await goToPosition(bot, chest.position.x, chest.position.y, chest.position.z, 2);
    const chestContainer = await opening(bot, () => bot.openContainer(chest));
    await chestContainer.deposit(item.type, null, to_put);
    await chestContainer.close();
    log(bot, `Successfully put ${to_put} ${itemName} in the chest.`);
    return true;
}

export async function takeFromChest(bot, itemName, num=-1) {
    assertActionOwner(bot);
    /**
     * Take the given item from the nearest chest, potentially from multiple slots.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item or block name to take from the chest.
     * @param {number} num, the number of items to take from the chest. Defaults to -1, which takes all items.
     * @returns {Promise<boolean>} true if the item was taken from the chest, false otherwise.
     * @example
     * await skills.takeFromChest(bot, "oak_log");
     * **/
    let chest = nearestChest(bot);
    if (!chest) {
        log(bot, `Could not find a chest or barrel nearby.`);
        return false;
    }
    await goToPosition(bot, chest.position.x, chest.position.y, chest.position.z, 2);
    const chestContainer = await opening(bot, () => bot.openContainer(chest));
    
    // Find all matching items in the chest
    let matchingItems = chestContainer.containerItems().filter(item => item.name === itemName);
    if (matchingItems.length === 0) {
        log(bot, `Could not find any ${itemName} in the chest.`);
        await chestContainer.close();
        return false;
    }
    
    let totalAvailable = matchingItems.reduce((sum, item) => sum + item.count, 0);
    let remaining = num === -1 ? totalAvailable : Math.min(num, totalAvailable);
    let totalTaken = 0;
    
    // Take items from each slot until we've taken enough or run out
    for (const item of matchingItems) {
        if (remaining <= 0) break;
        
        let toTakeFromSlot = Math.min(remaining, item.count);
        await chestContainer.withdraw(item.type, null, toTakeFromSlot);
        
        totalTaken += toTakeFromSlot;
        remaining -= toTakeFromSlot;
    }
    
    await chestContainer.close();
    log(bot, `Successfully took ${totalTaken} ${itemName} from the chest.`);
    return totalTaken > 0;
}

export async function viewChest(bot) {
    assertActionOwner(bot);
    /**
     * View the contents of the nearest chest.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @returns {Promise<boolean>} true if the chest was viewed, false otherwise.
     * @example
     * await skills.viewChest(bot);
     * **/
    let chest = nearestChest(bot);
    if (!chest) {
        log(bot, `Could not find a chest or barrel nearby.`);
        return false;
    }
    await goToPosition(bot, chest.position.x, chest.position.y, chest.position.z, 2);
    const chestContainer = await opening(bot, () => bot.openContainer(chest));
    let items = chestContainer.containerItems();
    if (items.length === 0) {
        log(bot, `The chest is empty.`);
    }
    else {
        log(bot, `The chest contains:`);
        for (let item of items) {
            log(bot, `${item.count} ${item.name}`);
        }
    }
    await chestContainer.close();
    return true;
}

export async function consume(bot, itemName="") {
    assertActionOwner(bot);
    /**
     * Eat/drink the given item.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemName, the item to eat/drink.
     * @returns {Promise<boolean>} true if the item was eaten, false otherwise.
     * @example
     * await skills.eat(bot, "apple");
     **/
    let item, name;
    if (itemName) {
        item = bot.inventory.findInventoryItem(itemName);
        name = itemName;
    }
    if (!item) {
        log(bot, `You do not have any ${name} to eat.`);
        return false;
    }
    await bot.equip(item, 'hand');
    await bot.consume();
    log(bot, `Consumed ${item.name}.`);
    return true;
}


// A stack tossed level lands 2.3 to 4 blocks off: the game gives each throw a lift of its own. A
// player who stays still picks it up from about 1.4 blocks, so from 2.6 to 3.6 blocks off every
// throw lands in their reach, and out of the bot's own.
//
// The pathfinder's goals count in whole blocks. An approach stops in the first cell within
// `approach` of the player, which can be a block nearer; the bot then backs off to the first cell
// more than `backoff` away, set a little under three so a cell exactly three blocks off counts.
const GIVE_STAND_LEVEL = { min: 2.6, max: 3.6, approach: 3.2, backoff: 2.9 };
// A player up on a block or a pillar needs the stack to drop onto what they stand on: from right
// below them it sails over the top, and from 2.5 blocks off it comes down on it.
const GIVE_STAND_ELEVATED = { min: 2.2, max: 3.5, approach: 2.5, backoff: 2.5 };
const GIVE_COLLECT_TIMEOUT_MS = 10000;
const GIVE_POLL_MS = 100;

export function giveStandingPlan(distance, { elevated = false } = {}) {
    const stand = elevated ? GIVE_STAND_ELEVATED : GIVE_STAND_LEVEL;
    if (distance < stand.min) return { action: 'backoff', distance: stand.backoff };
    if (distance > stand.max) return { action: 'approach', distance: stand.approach };
    return { action: 'toss', distance };
}

// A GoalFollow on the player measures 3D distance, so it is already "satisfied" when the player is
// two blocks above the bot. Walk to a point the same distance away horizontally instead.
async function backOffHorizontally(bot, player, distance) {
    const dx = bot.entity.position.x - player.position.x;
    const dz = bot.entity.position.z - player.position.z;
    const length = Math.hypot(dx, dz);
    const ux = length > 0.001 ? dx / length : 1;
    const uz = length > 0.001 ? dz / length : 0;
    await goToPosition(bot, player.position.x + ux * distance, bot.entity.position.y,
        player.position.z + uz * distance, 0.25);
}

function inventoryCount(bot, itemName) {
    return bot.inventory.items()
        .filter(item => item.name === itemName)
        .reduce((total, item) => total + item.count, 0);
}

export async function giveToPlayer(bot, itemType, username, num=1, options={}) {
    assertActionOwner(bot);
    /**
     * Give one of the specified item to the specified player
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} itemType, the name of the item to give.
     * @param {string} username, the username of the player to give the item to.
     * @param {number} num, the number of items to give. Defaults to 1.
     * @returns {Promise<boolean>} true if the item was given, false otherwise.
     * @example
     * await skills.giveToPlayer(bot, "oak_log", "player1");
     **/
    const timeoutMs = options.collectTimeoutMs ?? GIVE_COLLECT_TIMEOUT_MS;
    const pollMs = options.pollMs ?? GIVE_POLL_MS;
    // Names in any case, as a player is found by them.
    if (String(bot.username).toLowerCase() === String(username).toLowerCase()) {
        log(bot, `You cannot give items to yourself.`);
        return false;
    }
    let player = world.getPlayerEntity(bot, username);
    if (!player) {
        log(bot, `Could not find ${username}.`);
        return false;
    }
    if (player.id === bot.entity.id || player.username === bot.username) {
        log(bot, `You cannot give items to yourself.`);
        return false;
    }
    const available = inventoryCount(bot, itemType);
    if (available === 0) {
        log(bot, `You do not have any ${itemType} to give ${username}.`);
        return false;
    }
    const requested = num === -1 ? available : Math.min(num, available);
    if (num !== -1 && requested < num) {
        log(bot, `You only have ${available} ${itemType}; giving ${requested}.`);
    }

    // Measure the gap horizontally: a player two blocks up a pillar is only 1 block away in 3D when
    // the bot is at their feet, and a 1-block throw carries the stack right over the pillar.
    // Recheck once after moving: a 3D GoalFollow can stop short of the horizontal toss distance
    // when the player is above the bot.
    const planFor = target => {
        const { x, y, z } = bot.entity.position;
        const horizontal = Math.hypot(x - target.position.x, z - target.position.z);
        return giveStandingPlan(horizontal, { elevated: target.position.y > y + 1.2 });
    };
    for (let attempt = 0; attempt < 2; attempt++) {
        const current = world.getPlayerEntity(bot, username);
        if (!current) break;
        const plan = planFor(current);
        if (plan.action === 'toss') break;
        if (current.position.y > bot.entity.position.y + 1.2) await backOffHorizontally(bot, current, plan.distance);
        else if (plan.action === 'approach') await goToPlayer(bot, username, plan.distance);
        else await moveAwayFromEntity(bot, current, plan.distance);
    }
    player = world.getPlayerEntity(bot, username);
    if (!player || planFor(player).action !== 'toss') {
        log(bot, `Could not get into tossing range of ${username}.`);
        return false;
    }

    // Aim at the player's eyes rather than their feet, so the arc still reaches them when they
    // stand on a block or a pillar.
    const eyeHeight = player.eyeHeight ?? Math.min(player.height ?? 1.62, 1.62);
    await bot.lookAt(player.position.offset(0, eyeHeight, 0));
    assertActionOwner(bot);
    if (world.getPlayerEntity(bot, username) !== player || planFor(player).action !== 'toss') {
        log(bot, `${username} moved out of tossing range.`);
        return false;
    }

    // Watch for our own stacks landing, and for the target player picking them up. Both listeners
    // go on before the toss: the drop can land and be collected before discard() has even returned.
    const origin = bot.entity.position.clone();
    const known = new Set();
    for (const entity of Object.values(bot.entities ?? {})) {
        if (entity?.name === 'item') known.add(entity.id);
    }
    const dropped = new Map(); // item entity id -> stack size
    const pending = new Set(); // spawned near us, item metadata not seen yet
    const dropCount = entity => {
        // entitySpawn arrives before the item metadata packet, and getDroppedItem() throws while
        // the stack is still missing. Treat that as "wait for itemDrop" rather than crashing the bot.
        try {
            const item = typeof entity?.getDroppedItem === 'function' ? entity.getDroppedItem() : null;
            return item?.name === itemType ? (item.count ?? 1) : 0;
        }
        catch {
            return 0;
        }
    };
    const trackDrop = entity => {
        if (!entity || entity.name !== 'item' || entity.id == null) return;
        if (known.has(entity.id) || dropped.has(entity.id)) return;
        if (entity.position && entity.position.distanceTo(origin) > 4) return;
        const count = dropCount(entity);
        if (count > 0) {
            dropped.set(entity.id, count);
            pending.delete(entity.id);
        }
        else {
            pending.add(entity.id);
        }
    };
    let received = 0;
    const onCollect = (collector, collected) => {
        if (collector?.username !== player.username) return; // count only the resolved recipient
        const id = collected?.id;
        if (id == null) return;
        let count = dropped.get(id);
        if (count == null && pending.has(id)) {
            count = dropCount(collected);
            if (count > 0) pending.delete(id);
        }
        if (!count) return;
        dropped.delete(id);
        received += count;
    };

    bot.on('entitySpawn', trackDrop);
    bot.on('itemDrop', trackDrop);
    bot.on('playerCollect', onCollect);
    try {
        if (!await discard(bot, itemType, requested)) {
            log(bot, `You do not have any ${itemType} to give ${username}.`);
            return false;
        }
        // Stay put while the player collects: walking over our own stack would pick it back up.
        bot.pathfinder?.setGoal?.(null);
        const start = Date.now();
        while (received < requested && !bot.interrupt_code) {
            const remaining = timeoutMs - (Date.now() - start);
            if (remaining <= 0) break;
            await new Promise(resolve => setTimeout(resolve, Math.min(pollMs, remaining)));
        }
    }
    finally {
        bot.off('entitySpawn', trackDrop);
        bot.off('itemDrop', trackDrop);
        bot.off('playerCollect', onCollect);
    }

    if (received >= requested) {
        log(bot, `${username} received ${received} ${itemType}.`);
        return true;
    }
    log(bot, `${username} received ${received} of ${requested} ${itemType}; ${requested - received} still on the ground near you.`);
    return false;
}

// ---- block probes ----
// Decision-relevant probes of local blocks go through world.js's provider, so under fair play the bot only
// acts on blocks it has seen or remembers. The default provider reads the bot directly, as stock Mindcraft
// always did. Actions handed a block to dig or place still use that block's own object.
function queryBlock(bot, pos) {
    const queries = worldQueries();
    return (queries.believedAt ?? queries.blockAt)(bot, pos);
}
function unknownUnseen(bot, pos) {
    return worldQueries().whyNoBlock(bot, pos) === 'unseen';
}

const DEATH_MEMORY_MS = 2 * 60 * 1000;
const DEATH_RADIUS = 10;

export function rememberDeaths(bot) {
    /**
     * Start keeping the places of the bot's deaths. Called once, by the self_preservation mode.
     **/
    if (bot.deathPlaces) return;
    bot.deathPlaces = [];
    bot.on?.('death', () => {
        const now = Date.now();
        bot.deathPlaces = bot.deathPlaces.filter(place => now < place.until);
        const places = [bot.entity.position.clone()];
        // what it was after when it died, or just before: a bot pulled off its command by a mode dies with none running
        if (bot.lastTarget && now - bot.lastTarget.time < 60000) places.push(bot.lastTarget.position.clone());
        for (const position of places) {
            const known = bot.deathPlaces.find(place => !place.radius && place.position.distanceTo(position) <= DEATH_RADIUS);
            const lasts = known ? Math.min(known.lasts * 2, 8 * DEATH_MEMORY_MS) : DEATH_MEMORY_MS;
            if (known) bot.deathPlaces.splice(bot.deathPlaces.indexOf(known), 1);
            bot.deathPlaces.push({ position, lasts, until: now + lasts });
        }
        bot.lastTarget = null;
        if (bot.deathPlaces.length > 16) bot.deathPlaces.splice(0, bot.deathPlaces.length - 16);
    });
}

export function nearRecentDeath(bot, position) {
    /**
     * Whether a position is near where the bot died a short while ago, or near what it was after when it died.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {Vec3} position, the position to ask about.
     * @returns {boolean} true if it is.
     **/
    if (!bot.deathPlaces || bot.deathPlaces.length === 0 || !position) return false;
    const now = Date.now();
    return bot.deathPlaces.some(place => now < place.until && place.position.distanceTo(position) <= (place.radius || DEATH_RADIUS));
}

export function nearlyDrowned(bot) {
    /**
     * Called by the self_preservation mode when it has to end an action to get the bot to air. The second time
     * that happens near the same block (within 1.5 blocks of it, while the bot is within 12 blocks of that target),
     * that block is given up for 1 minute with a narrow radius (1.5) so reachable veins aren't locked out.
     **/
    const now = Date.now();
    if (!bot.deathPlaces || !bot.lastTarget || now - bot.lastTarget.time > 60000) return;
    const position = bot.lastTarget.position.clone();
    if (bot.entity.position.distanceTo(position) > 12) return; // ran out of air far from the target on the way there
    bot.airStrikes = (bot.airStrikes || []).filter(strike => now - strike.time < DEATH_MEMORY_MS);
    if (bot.airStrikes.some(strike => now - strike.time < 15000)) return; // the same time under water
    const earlier = bot.airStrikes.some(strike => strike.position.distanceTo(position) <= 1.5);
    bot.airStrikes.push({ position, time: now });
    if (earlier) bot.deathPlaces.push({ position, radius: 1.5, airOnly: true, lasts: 60000, until: now + 60000 });
}

function headFor(bot, position) {
    // what the bot is on its way to, for rememberDeaths
    bot.lastTarget = { position: new Vec3(position.x, position.y, position.z), time: Date.now() };
}

export function ownAir(bot) {
    /**
     * Make bot.oxygenLevel the bot's own air. mineflayer sets it from the metadata of ANY entity that reports an
     * air supply (lib/plugins/entities.js: no test that the entity is the bot), so beside another bot, or a mob
     * in water, a drowning bot reads 20 and does nothing, and a dry one reads 0 and stops what it is doing.
     * The bot's own value is kept with its entity, so read it from there. Called once, by the self_preservation mode.
     **/
    if (bot.ownAirSet) return;
    bot.ownAirSet = true;
    const keys = bot.registry.entitiesByName?.player?.metadataKeys;
    const found = keys ? keys.indexOf('air_supply') : -1;
    const key = found >= 0 ? found : 1;
    const read = () => {
        const ticks = bot.entity?.metadata?.[key];
        return typeof ticks === 'number' ? Math.round(ticks / 15) : 20;
    };
    try {
        Object.defineProperty(bot, 'oxygenLevel', { get: read, set: () => {}, configurable: true, enumerable: true });
    } catch (err) { /* left as it was */ }
    // mineflayer's digTime treats any water block at eye level as submerged (5x slower), even thin flowing water
    // whose surface is below eye height (e.g. level 4..7 while standing in a 1-block-deep hole). Match the server's
    // actual fluid-height check so digs in shallow flowing water run at true 1x speed instead of 5x (47s obsidian).
    const origEyeBlock = bot._getBlockAtEyeLevel;
    if (origEyeBlock) {
        bot._getBlockAtEyeLevel = () => {
            const b = origEyeBlock();
            if (!b || (b.name !== 'water' && b.name !== 'flowing_water')) return b;
            const level = Number(b._properties?.level ?? b.metadata ?? 0);
            if (level >= 1 && level <= 7) {
                const above = queryBlock(bot, b.position.offset(0, 1, 0));
                if (!isWaterBlock(above)) {
                    const eyeY = bot.entity.position.y + (bot.entity.eyeHeight || 1.62);
                    const fluidTop = b.position.y + (8 - level) / 9;
                    if (eyeY - 0.11111111 >= fluidTop + 0.05) return null;
                }
            }
            return b;
        };
    }
    // the server sends a full air supply after a respawn only if it differs from the default, so start full
    bot.on?.('death', () => { if (bot.entity?.metadata) bot.entity.metadata[key] = 300; });
    bot.on?.('spawn', () => { if (bot.entity?.metadata && !(bot.entity.metadata[key] > 0)) bot.entity.metadata[key] = 300; });
}

export function isWaterBlock(block) {
    /**
     * Whether a block has water in it: water itself, the plants that only grow in it, and any waterlogged block.
     * A flooded cave is full of waterlogged glow lichen, and a head in one of those is a head under water.
     **/
    if (!block) return false;
    if (block.name === 'water' || block.name === 'bubble_column' || /seagrass|kelp/.test(block.name)) return true;
    if (block.boundingBox === 'block' || block.name === 'air' || block.name === 'cave_air') return false;
    try {
        const waterlogged = block.getProperties?.().waterlogged;
        return waterlogged === true || waterlogged === 'true';
    } catch (err) {
        return false;
    }
}

export async function swimToSurface(bot, max_seconds=20) {
    if (!bot.entity) return true;
    /**
     * Get your head out of the water to breathe: straight up when the water is open above, otherwise
     * to the nearest air pocket. Stays until the air is back up when it was running low.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} max_seconds, how long to keep trying. Defaults to 20.
     * @returns {Promise<boolean>} true if the bot's head is above water.
     * @example
     * await skills.swimToSurface(bot);
     **/
    const headInWater = () => isWaterBlock(queryBlock(bot, bot.entity.position.offset(0, 1.62, 0)));
    if (!headInWater()) return true;
    // tells the self_preservation mode that the bot is on its way to air already, so it does not cut in
    bot.surfacing = Date.now();
    try {
        return await surface(bot, max_seconds, headInWater);
    } finally {
        bot.surfacing = 0;
    }
}

async function surface(bot, max_seconds, headInWater) {
    const start = Date.now();
    const low_on_air = bot.oxygenLevel !== undefined && bot.oxygenLevel < 10;
    if (!waterOpensAbove(bot)) {
        // straight up is a ceiling. jumping into it only wastes the air that is left.
        // the nearest pocket by swimming, and failing that where the bot last had its head in the air: a bot that
        // swam down into a flooded cave is further from any air than a search of the water round it goes
        let air = findAirPocket(bot, 40);
        if (!air && bot.lastAirPlace && bot.lastAirPlace.distanceTo(bot.entity.position) < 80) air = bot.lastAirPlace;
        if (!air) {
            log(bot, `No air to swim up to.`);
            // higher up there may be some: rise as far as the water lets it, and whoever called looks again from there
            bot.setControlState('jump', true);
            const rise_start = Date.now();
            while (headInWater() && Date.now() - rise_start < 1500 && !bot.interrupt_code) {
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            bot.setControlState('jump', false);
            return !headInWater();
        }
        const movements = new pf.Movements(bot);
        movements.canDig = false;
        movements.allow1by1towers = false;
        const goal = new pf.goals.GoalBlock(air.x, air.y, air.z);
        // not goto: it waits on a goal that others take away. the action this swim cut in on was told to stop its
        // pathfinder, and that request is carried out on the next goal set, which is this one: the bot then hung
        // under water with no goal and no key held until it drowned. so the goal is watched, and given again
        let no_path = false;
        const onPath = (result) => { if (result.status === 'noPath') no_path = true; };
        bot.on?.('path_update', onPath);
        let given = 0;
        // the path executor can stand a block from the air and not get there (seen: on the floor under a stone
        // roof, the pocket in the next column, no key held for the twelve seconds the bot had left). a bot that
        // has not moved for a second is steered by hand: face the pocket, swim forward and up
        let moved_from = bot.entity.position.clone();
        let moved_at = Date.now();
        try {
            // a bot whose head is out of the water has what it came for, however that happened (carried up by a
            // current, a block dug away, moved by the server). going on to the pocket it chose from under water is
            // then a walk to a place it has no reason to be at, from wherever it is now
            while (headInWater() && Date.now() - start < max_seconds * 1000 && !bot.interrupt_code) {
                if (no_path) {
                    // no way there by swimming alone: once more, digging allowed
                    if (movements.canDig) break;
                    movements.canDig = true;
                    no_path = false;
                    bot.pathfinder.setGoal(null);
                }
                if (bot.entity.position.distanceTo(moved_from) > 0.4) {
                    moved_from = bot.entity.position.clone();
                    moved_at = Date.now();
                } else if (Date.now() - moved_at > 1000) {
                    bot.pathfinder.setGoal(null);
                    const by_hand = Date.now();
                    while (headInWater() && Date.now() - by_hand < 2000 && !bot.interrupt_code) {
                        await bot.lookAt(new Vec3(air.x + 0.5, bot.entity.position.y + 1.62, air.z + 0.5), true);
                        const off = Math.hypot(air.x + 0.5 - bot.entity.position.x, air.z + 0.5 - bot.entity.position.z);
                        bot.setControlState('forward', off > 0.3);
                        bot.setControlState('jump', true);
                        await new Promise(resolve => setTimeout(resolve, 50));
                    }
                    bot.setControlState('forward', false);
                    moved_from = bot.entity.position.clone();
                    moved_at = Date.now();
                    continue;
                }
                if (!bot.pathfinder.goal) {
                    if (goal.isEnd(bot.entity.position.floored()) || ++given > 10) break;
                    bot.pathfinder.setMovements(movements);
                    bot.pathfinder.setGoal(goal);
                }
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        } finally {
            bot.removeListener?.('path_update', onPath);
            bot.pathfinder.setGoal(null);
        }
    }
    // whatever got it closest, try to surface from there. the key is pressed again every time round: an action
    // that was ended lets go of every key as it finishes
    while (headInWater() && Date.now() - start < max_seconds * 1000 && !bot.interrupt_code) {
        bot.setControlState('jump', true);
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    bot.setControlState('jump', true);
    // air comes back in a few seconds. going under again with little of it is how bots drown
    const refill_start = Date.now();
    while (low_on_air && !headInWater() && bot.oxygenLevel < 20 && Date.now() - refill_start < 5000 && !bot.interrupt_code) {
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    bot.setControlState('jump', false);
    return !headInWater();
}

export function waterOpensAbove(bot) {
    /**
     * Whether the water above the bot leads straight up to air, so swimming up reaches the surface.
     **/
    const feet = bot.entity.position.floored();
    for (let dy = 1; dy <= 20; dy++) {
        const block = queryBlock(bot, feet.offset(0, dy, 0));
        if (!block || block.boundingBox !== 'empty') return false;
        if (!isWaterBlock(block)) return true;
    }
    return false;
}

export function waterDepthAbove(bot) {
    /**
     * (z1) How many blocks of water are over the bot's head when it leads straight up to air, as far as 40 up.
     * -1 when it does not: something solid is in the way, or it is deeper than that.
     **/
    const feet = bot.entity.position.floored();
    for (let dy = 1; dy <= 40; dy++) {
        const block = queryBlock(bot, feet.offset(0, dy, 0));
        if (!block || block.boundingBox !== 'empty') return -1;
        if (!isWaterBlock(block)) return dy - 1;
    }
    return -1;
}

function findAirPocket(bot, max_distance) {
    /**
     * The nearest place, by swimming through water, where a bot floats with its head in the air.
     * @returns {Vec3|null} the water block the bot's feet would be in.
     **/
    const isWater = isWaterBlock;
    const isAir = (block) => block && block.boundingBox === 'empty' && !isWater(block) && block.name !== 'lava';
    const start = bot.entity.position.floored();
    const seen = new Set([`${start.x},${start.y},${start.z}`]);
    const queue = [start];
    let head = 0;
    const directions = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]];
    while (head < queue.length && seen.size < 12000) {
        const pos = queue[head++];
        if (isAir(queryBlock(bot, pos.offset(0, 1, 0)))) return pos;
        for (const [dx, dy, dz] of directions) {
            const next = pos.offset(dx, dy, dz);
            const key = `${next.x},${next.y},${next.z}`;
            if (seen.has(key) || next.manhattanDistanceTo(start) > max_distance) continue;
            seen.add(key);
            if (isWater(queryBlock(bot, next))) queue.push(next);
        }
    }
    return null;
}

export async function swimToShore(bot) {
    /**
     * Swim straight to the nearest dry place to stand and climb out. For water with sides too steep for the pathfinder.
     * @returns {Promise<boolean>} true if the bot is standing out of the water.
     **/
    const feet = bot.entity.position.floored();
    const isFree = (block) => block && block.boundingBox !== 'block' && !isWaterBlock(block) && block.name !== 'lava';
    const spots = [];
    for (let dx = -6; dx <= 6; dx++) {
        for (let dz = -6; dz <= 6; dz++) {
            for (let dy = -1; dy <= 2; dy++) {
                const spot = feet.offset(dx, dy, dz);
                if (queryBlock(bot, spot.offset(0, -1, 0))?.boundingBox === 'block' && isFree(queryBlock(bot, spot)) && isFree(queryBlock(bot, spot.offset(0, 1, 0)))) {
                    spots.push(spot);
                }
            }
        }
    }
    spots.sort((a, b) => a.distanceTo(feet) - b.distanceTo(feet));
    for (const spot of spots.slice(0, 2)) {
        const start = Date.now();
        let out = false;
        while (!out && Date.now() - start < 5000 && !bot.interrupt_code) {
            await bot.lookAt(spot.offset(0.5, 1.6, 0.5), true);
            bot.setControlState('forward', true);
            bot.setControlState('jump', true);
            await new Promise(resolve => setTimeout(resolve, 100));
            out = !bot.entity.isInWater && bot.entity.onGround;
        }
        bot.clearControlStates?.();
        if (out) return true;
    }
    return false;
}

async function getFree(bot) {
    if (!bot.entity) return;
    /**
     * Deal with what keeps the bot from moving at all, which the pathfinder can't plan around:
     * sitting in a boat or minecart, lying in bed, or being inside a block like fallen gravel or a cobweb.
     **/
    if (bot.vehicle) {
        // sneaking is what gets a player out of a vehicle. bot.dismount() sends a jump, which newer servers ignore
        bot.setControlState('sneak', true);
        await new Promise(resolve => setTimeout(resolve, 500));
        bot.setControlState('sneak', false);
        bot.vehicle = null; // not always cleared when the server lets the bot out
    }
    if (bot.isSleeping) {
        try { await bot.wake(); } catch (err) { /* already awake */ }
    }
    // a block counts as around the bot if it fills the point at the bot's eyes or shins,
    // which leaves out the slab or path block it may be standing on
    const blockAround = (height) => {
        const point = bot.entity.position.offset(0, height, 0);
        const block = queryBlock(bot, point);
        if (!block || !block.diggable) return null;
        // cobweb and powder snow have no shape to be inside, yet a bot in either is held where it is
        if (block.name === 'cobweb') return block;
        // a bot sunk in powder snow can't walk out of it, and freezes while it stays
        if (block.name === 'powder_snow') return block;
        const local = point.minus(block.position);
        const inside = (block.shapes || []).some(([x1, y1, z1, x2, y2, z2]) =>
            local.x >= x1 && local.x <= x2 && local.y >= y1 && local.y <= y2 && local.z >= z1 && local.z <= z2);
        return inside ? block : null;
    };
    // head first, to stop suffocating. sand and gravel above drop into the gap, so after digging
    // give them a moment to land and look again
    let dug = false;
    let clear_checks = 0;
    // at the feet only dig what can land on or tangle a bot. digging anything else there risks digging away what it stands on
    const canBury = (block) => /sand$|gravel|concrete_powder|cobweb|powder_snow/.test(block.name);
    for (let i = 0; i < 20 && !bot.interrupt_code; i++) {
        const at_feet = blockAround(0.2);
        const block = blockAround(1.5) || (at_feet && canBury(at_feet) ? at_feet : null);
        if (!block) {
            if (!dug || ++clear_checks >= 2) break;
            await new Promise(resolve => setTimeout(resolve, 400));
            continue;
        }
        clear_checks = 0;
        dug = true;
        try {
            await bot.tool.equipForBlock(block);
            await bot.dig(block, true);
        } catch (err) {
            break;
        }
    }
}


// Searches for a path to the goal for up to timeoutMs, and returns the pathfinder's last result.
//
// bot.pathfinder.getPathTo(movements, goal, timeout) looks like it searches for `timeout` ms, but it runs
// only the first slice of the search: the pathfinder stops after bot.pathfinder.tickTimeout (40 ms) and
// reports "partial", expecting to be called again. So any route that takes longer than 40 ms to find came
// back as not found. This keeps going until the search succeeds, fails or runs out of time, and lets the
// game run between slices so the bot does not freeze while it thinks.
//
// The comment sits outside the function body on purpose: only functions with a doc block inside are
// described to the model as skills, and this is a helper, not a skill.
export async function searchPath(bot, movements, goal, timeoutMs) {
    movements.updateLavaAvoidance?.(); // getPathTo does this before searching; keep the same behavior
    let last = null;
    for (const { result } of bot.pathfinder.getPathFromTo(movements, bot.entity.position, goal, { timeout: timeoutMs })) {
        last = result;
        if (result.status !== 'partial' || bot.interrupt_code) break;
        await new Promise(resolve => setImmediate(resolve));
        if (bot.interrupt_code) break;
    }
    return last;
}

// Snow drops nothing without a shovel, but it breaks by hand in a moment, and snowy ground is full of it: a walk
// that stopped for snow ended at the first snow layer in its way. So snow is dug whatever is in hand. Only snow:
// another block the tool can't harvest still stops the walk, however quickly it would break, since digging it
// wastes it (diamond ore with a gold pickaxe breaks in about a second and drops nothing).
/**
 * Would goToPosition stop a walk that digs this block with the best tool the bot has: one it can't harvest, and
 * not snow? Route planning leaves such blocks out, so a route goes round stone the bot has no pickaxe for instead
 * of planning through it and being stopped at the first block, again on every try.
 */
function walkStopsAt(bot, block) {
    if (!block?.type || typeof block.canHarvest !== 'function' || mc.isSnow(block.name)) return false;
    const tool = bot.pathfinder?.bestHarvestTool?.(block) ?? null;
    return !block.canHarvest(tool ? tool.type : null);
}

export async function goToGoal(bot, goal) {
    assertActionOwner(bot);
    /**
     * Navigate to the given goal. Use doors and attempt minimally destructive movements.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {pf.goals.Goal} goal, the goal to navigate to.
     **/
    if (bot.interrupt_code) return false;

    // (y1c) where the time of a walk goes, for the log: see pfProfile
    const prof_t0 = Date.now();
    const prof_from = bot.entity.position.clone();
    const prof_before = pfSnapshot(bot);
    await getFree(bot);
    // the path itself stops to breathe where it can, so only surface first when the air is running out
    if (bot.oxygenLevel === undefined || bot.oxygenLevel < 10)
        await swimToSurface(bot);

    // the blocks a search wanted to dig and could not, for want of a tool, and how often: said when no path is found
    const no_tool = new Map();

    // don't plan to dig through what goToPosition would stop digging (walkStopsAt): a block the bot has no tool to
    // harvest, which it would only stop in front of. Snow is dug by hand. This is a price on the dig, through the
    // pathfinder's break exclusions, which add up: at 100 the search leaves the block out, and another exclusion
    // can lower it again for a walk that takes the slow dig on purpose
    const stopAt = (block) => {
        if (!walkStopsAt(bot, block)) return 0;
        no_tool.set(block.name, (no_tool.get(block.name) ?? 0) + 1);
        return 100;
    };

    // The ways a route may move, tried in this order. The walk moves the way of the first search that found a route.
    const ways = {
        // a way that breaks nothing at all: through the doors, up the ladders. a dig costs the other searches
        // little, so they would go through the wall of a house rather than walk round to its door
        intact: () => ({ canDig: false, placeCost: 2 }),
        // where that way comes down on farmland, which breaks it and its crop, a way that leaves no trace
        traceless: () => ({ canDig: false, neverTrample: true, scafoldingBlocks: [], allow1by1towers: false }),
        // digging, but not glass, and only where a way round would be much longer
        nonDestructive: () => ({ placeCost: 2, digCost: 10, cantBreak: ['glass', 'glass_pane'] }),
        destructive: () => ({}),
    };
    // Every search, and the walk, gets Movements of its own built here: all of them price the same blocks out, and
    // a setting made for one search can't carry over to another, or to the walk.
    const movementsFor = (way, overrides = {}) => {
        const { cantBreak = [], ...options } = { ...ways[way](), ...overrides };
        const movements = Object.assign(new pf.Movements(bot), options);
        for (const name of cantBreak) movements.blocksCantBreak.add(mc.getBlockId(name));
        movements.exclusionAreasBreak?.push(stopAt);
        return movements;
    };

    let walk_way = 'destructive';
    const pathfind_timeout = 1000;
    // a full search takes a while. under water that is breath, so look only briefly there
    const search_ms = bot.entity.isInWater ? 100 : pathfind_timeout;
    // the first search is the scout: landings on farmland cost it nothing, it only marks them
    const intact = bot.entity.isInWater ? null : await searchPath(bot, movementsFor('intact', { trampleCost: 0 }), goal, pathfind_timeout / 2);
    if (bot.interrupt_code) return false;
    const over_farmland = intact?.status === 'success' && intact.path?.some(move => move.trampling ||
        queryBlock(bot, new Vec3(move.x, move.y - 1, move.z))?.name === 'farmland');
    const traceless = over_farmland ? await searchPath(bot, movementsFor('traceless'), goal, pathfind_timeout) : null;
    if (bot.interrupt_code) return false;
    if (traceless?.status === 'success') {
        walk_way = 'traceless';
        log(bot, `Found a path that leaves everything as it is.`);
    }
    else if (intact?.status === 'success') {
        walk_way = 'intact';
        log(bot, `Found a path that breaks no blocks.`);
    }
    else {
        const nonDestructivePath = await searchPath(bot, movementsFor('nonDestructive'), goal, search_ms);
        if (bot.interrupt_code) return false;
        if (nonDestructivePath?.status === 'success') {
            walk_way = 'nonDestructive';
            log(bot, `Found non-destructive path.`);
        } else {
            const destructivePath = await searchPath(bot, movementsFor('destructive'), goal, pathfind_timeout);
            if (bot.interrupt_code) return false;
            if (destructivePath?.status === 'success') {
                log(bot, `Found destructive path.`);
            } else {
                const blocked = [...no_tool].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([name]) => name);
                log(bot, `Path not found, but attempting to navigate anyway using destructive movements.` +
                    (blocked.length ? ` You have no tool that can mine ${blocked.join(', ')}, so no path digs through ${blocked.length > 1 ? 'them' : 'it'}.` : ''));
            }
        }
    }

    const doorCheckInterval = startDoorInterval(bot);
    const unregister = onActionCleanup(bot, () => clearInterval(doorCheckInterval));

    // the pathfinder retries forever when the bot can't physically follow its path, so give up after a few tries in one spot
    const max_stuck_resets = 4;
    let stuck_resets = 0;
    let stuck_pos = null;
    let stuck_error = null;
    const onPathReset = (reason) => {
        if (reason !== 'stuck') return;
        const pos = bot.entity.position;
        stuck_resets = stuck_pos && stuck_pos.distanceTo(pos) < 1 ? stuck_resets + 1 : 1;
        stuck_pos = pos.clone();
        if (stuck_resets >= max_stuck_resets) {
            stuck_error = new Error(`Got stuck at ${pos.floored()} and could not move along the path`);
            bot.pathfinder.setGoal(null);
        }
    };
    bot.on?.('path_reset', onPathReset);

    // whatever the reason, a bot that has neither moved nor dug for this long is not going to arrive.
    const max_stalled_ms = 30000;
    const max_dig_ms = 60000;
    const itemCount = () => (bot.inventory?.items?.() ?? []).reduce((sum, item) => sum + item.count, 0);
    let last_progress = Date.now();
    let last_pos = bot.entity.position.clone();
    let last_item_count = itemCount();
    let dig_block = null;
    let dig_start = 0;
    const onDigCompleted = () => { last_progress = Date.now(); };
    bot.on?.('diggingCompleted', onDigCompleted);
    const stallInterval = setInterval(() => {
        const now = Date.now();
        const digging = bot.targetDigBlock?.position?.toString() ?? null;
        if (digging !== dig_block) {
            dig_block = digging;
            dig_start = now;
        }
        const item_count = itemCount();
        if ((digging && now - dig_start < max_dig_ms) || item_count !== last_item_count || bot.entity.position.distanceTo(last_pos) > 2) {
            last_progress = now;
            last_pos = bot.entity.position.clone();
            last_item_count = item_count;
        }
        else if (now - last_progress > max_stalled_ms && !(typeof goal.isEnd === 'function' && goal.isEnd(bot.entity.position.floored()))) {
            stuck_error = new Error(`Stopped making progress at ${bot.entity.position.floored()}`);
            last_progress = now;
            bot.pathfinder.setGoal(null);
        }
    }, 1000);

    const prof_t1 = Date.now();
    bot.pathfinder.setMovements(movementsFor(walk_way));
    const remaining = () => (typeof goal.heuristic === 'function' ? goal.heuristic(bot.entity.position.floored()) : 0);
    let closest = remaining();
    let swam_to_shore = false;
    let drains = 0;
    try {
        for (let attempt = 0; ; attempt++) {
            try {
                await bot.pathfinder.goto(goal);
                clearInterval(doorCheckInterval);
                return true;
            } catch (err) {
                bot.pathfinder.setGoal?.(null);
                if (bot.interrupt_code || stuck_error) throw err;
                if (bot.entity.isInWater && !swam_to_shore) {
                    swam_to_shore = true;
                    if (await swimToShore(bot)) continue;
                }
                if (err.name === 'Timeout' && attempt < 12 && remaining() < closest - 2) {
                    closest = remaining();
                    stuck_resets = 0;
                    continue;
                }
                if (err.name === 'NoPath' && drains < 4 && goal.y !== undefined && goal.y > bot.entity.position.y + 1) {
                    drains++;
                    if (await drainFallingColumn(bot)) {
                        stuck_resets = 0;
                        last_progress = Date.now();
                        continue;
                    }
                }
                throw err;
            }
        }
    } catch (err) {
        throw stuck_error ?? err;
    } finally {
        clearInterval(doorCheckInterval);
        clearInterval(stallInterval);
        bot.removeListener?.('diggingCompleted', onDigCompleted);
        bot.removeListener?.('path_reset', onPathReset);
        unregister();
        pfProfile(bot, 'goToGoal', prof_t0, prof_t1, prof_from, prof_before);
    }
}

// (y1c) One line in the log for each walk when PF_PROF is set
function pfSnapshot(bot) {
    const prof = bot.pathfinder?.prof;
    return prof ? JSON.parse(JSON.stringify(prof)) : null;
}
function pfProfile(bot, what, t0, t1, from, before) {
    const prof = bot.pathfinder?.prof;
    if (!prof || !before || !process.env.PF_PROF) return;
    const diff = (now, was) => Object.fromEntries(Object.entries(now).map(([k, v]) => [k, v - (was[k] ?? 0)]).filter(([, v]) => v > 0)
        .sort((a, b) => b[1] - a[1]));
    const to = bot.entity.position;
    console.log(`[pfprof] ${bot.username} ${what} pre=${t1 - t0}ms total=${Date.now() - t0}ms moved=${from.distanceTo(to).toFixed(1)} dy=${(to.y - from.y).toFixed(1)}` +
        ` searches=${prof.searches - before.searches} searchMs=${Math.round(prof.searchMs - before.searchMs)}` +
        ` ticks=${JSON.stringify(diff(prof.ticks, before.ticks))} resets=${JSON.stringify(diff(prof.resets, before.resets))}`);
}

const FALLING_BLOCKS = new Set(['sand', 'red_sand', 'gravel']);

/**
 * (y1d) Lets a column of sand or gravel beside the bot run out: the lowest block of the column is dug, what was on
 * it comes down, and that is dug again until nothing more comes. Returns whether anything was gained.
 */
async function drainFallingColumn(bot) {
    const feet = bot.entity.position.floored();
    const solid = (block) => block && block.boundingBox === 'block';
    const carried = () => bot.inventory.items().reduce((sum, stack) => sum + stack.count, 0);
    const lowest = (base) => {
        for (let dy = 0; dy <= 3; dy++) {
            const block = queryBlock(bot, base.offset(0, dy, 0));
            if (!block) return null;
            if (block.name === 'water' || block.name === 'lava') return null;
            if (solid(block)) return block;
        }
        return null;
    };
    let column = null;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const base = feet.offset(dx, 0, dz);
        if (!solid(queryBlock(bot, base.offset(0, -1, 0)))) continue;
        const first = lowest(base);
        if (!first || !first.diggable || walkStopsAt(bot, first)) continue;
        const over = queryBlock(bot, first.position.offset(0, 1, 0));
        if (!FALLING_BLOCKS.has(first.name) && !FALLING_BLOCKS.has(over?.name)) continue;
        let top = first.position.offset(0, 1, 0);
        while (FALLING_BLOCKS.has(queryBlock(bot, top)?.name)) top = top.offset(0, 1, 0);
        const cap = queryBlock(bot, top);
        if (!cap || cap.name === 'water' || cap.name === 'lava' || isWaterBlock(cap)) continue;
        column = base;
        break;
    }
    if (!column) return false;
    const before = carried();
    log(bot, `No way up from under sand or gravel: letting the column at ${column.x}, ${column.z} run out.`);
    let empty_since = 0;
    for (let digs = 0; digs < 48 && !bot.interrupt_code; ) {
        const block = lowest(column);
        if (!block) {
            if (!empty_since) empty_since = Date.now();
            if (Date.now() - empty_since > 900) break;
            await new Promise(resolve => setTimeout(resolve, 100));
            continue;
        }
        empty_since = 0;
        // the first dig takes what holds the column up, which may be any block. after it only sand and gravel come
        // down to the foot of the column: anything else there was over the column, and stays
        if (digs > 0 && !FALLING_BLOCKS.has(block.name)) break;
        if (!block.diggable || walkStopsAt(bot, block)) break;
        try {
            await bot.tool.equipForBlock(block);
            await bot.dig(block, true);
        } catch (err) {
            // a dig that fails or is refused ends the drain: trying the same block again gets no further
            break;
        }
        digs++;
    }
    if (bot.interrupt_code) return false;
    const movements = bot.pathfinder.movements;
    try {
        const careful = new pf.Movements(bot);
        careful.canDig = false;
        careful.allow1by1towers = false;
        careful.scafoldingBlocks = [];
        bot.pathfinder.setMovements(careful);
        await bot.pathfinder.goto(new pf.goals.GoalBlock(column.x, column.y, column.z));
    } catch (err) {
        /* what lies in reach is picked up from here */
    } finally {
        if (movements) bot.pathfinder.setMovements(movements);
    }
    if (bot.interrupt_code) return false;
    await new Promise(resolve => setTimeout(resolve, 400));
    return carried() > before;
}

let _doorInterval = null;
export function startDoorInterval(bot) {
    // Start helper interval that opens nearby doors if the bot is stuck. Returns the interval id.
    // It is exported for tests only. Its comment is not a doc comment, so it stays out of the skill docs
    // the model reads: a walk starts and stops it.
    if (_doorInterval) {
        clearInterval(_doorInterval);
    }
    let prev_pos = bot.entity.position.clone();
    let prev_check = Date.now();
    let stuck_time = 0;


    const doorCheckInterval = setInterval(() => {
        if (bot.interrupt_code) return;
        const now = Date.now();
        if (bot.entity.position.distanceTo(prev_pos) >= 0.1) {
            stuck_time = 0;
        } else {
            stuck_time += now - prev_check;
        }
        
        if (stuck_time > 1200) {
            // shuffle positions so we're not always opening the same door
            const positions = [
                bot.entity.position.clone(),
                bot.entity.position.offset(0, 0, 1),
                bot.entity.position.offset(0, 0, -1), 
                bot.entity.position.offset(1, 0, 0),
                bot.entity.position.offset(-1, 0, 0),
            ];
            let elevated_positions = positions.map(position => position.offset(0, 1, 0));
            positions.push(...elevated_positions);
            positions.push(bot.entity.position.offset(0, 2, 0)); // above head
            positions.push(bot.entity.position.offset(0, -1, 0)); // below feet
            
            let currentIndex = positions.length;
            while (currentIndex != 0) {
                let randomIndex = Math.floor(Math.random() * currentIndex);
                currentIndex--;
                [positions[currentIndex], positions[randomIndex]] = [
                positions[randomIndex], positions[currentIndex]];
            }
            
            for (let position of positions) {
                let block = queryBlock(bot, position);
                if (block && block.name &&
                    !block.name.includes('iron') &&
                    (block.name.includes('door') ||
                     block.name.includes('fence_gate') ||
                     block.name.includes('trapdoor'))) 
                {
                    // An open door isn't in the way, and clicking it would shut it on the bot.
                    if (block.getProperties?.()?.open === true) continue;
                    bot.activateBlock(block).catch(error => console.warn('Door interaction:', error.message));
                    break;
                }
            }
            stuck_time = 0;
        }
        prev_pos = bot.entity.position.clone();
        prev_check = now;
    }, 200);
    _doorInterval = doorCheckInterval;
    return doorCheckInterval;
}

export async function goToPosition(bot, x, y, z, min_distance=2) {
    assertActionOwner(bot);
    /**
     * Navigate to the given position.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} x, the x coordinate to navigate to. If null, the bot's current x coordinate will be used.
     * @param {number} y, the y coordinate to navigate to. If null, the bot's current y coordinate will be used.
     * @param {number} z, the z coordinate to navigate to. If null, the bot's current z coordinate will be used.
     * @param {number} distance, the distance to keep from the position. Defaults to 2.
     * @returns {Promise<boolean>} true if the position was reached, false otherwise.
     * @example
     * let position = world.world.getNearestBlock(bot, "oak_log", 64).position;
     * await skills.goToPosition(bot, position.x, position.y, position.x + 20);
     **/
    if (x == null || y == null || z == null) {
        log(bot, `Missing coordinates, given x:${x} y:${y} z:${z}`);
        return false;
    }
    if (modeIsOn(bot, 'cheat')) {
        bot.chat('/tp @s ' + x + ' ' + y + ' ' + z);
        log(bot, `Teleported to ${x}, ${y}, ${z}.`);
        return true;
    }
    
    // Snow drops nothing without a shovel, but it breaks by hand in a moment, and snowy ground is full of it: a
    // walk that stopped for snow ended at the first snow layer in its way. So snow is dug whatever is in hand.
    const checkDigProgress = () => {
        // only the pathfinder's own digging. a bot digging itself out of a cobweb or of the gravel that
        // buried it (getFree) has to get through whatever it is in, tool or no tool
        if (bot.targetDigBlock && (typeof bot.pathfinder.isMining !== 'function' || bot.pathfinder.isMining())) {
            const targetBlock = bot.targetDigBlock;
            const itemId = bot.heldItem ? bot.heldItem.type : null;
            if (!targetBlock.canHarvest(itemId) && !mc.isSnow(targetBlock.name)) {
                log(bot, `Pathfinding stopped: Cannot break ${targetBlock.name} with current tools.`);
                bot.pathfinder.stop();
                bot.stopDigging();
            }
        }
    };
    
    const progressInterval = setInterval(checkDigProgress, 1000);
    const target = new Vec3(x, y, z);
    const whereAmI = () => {
        const pos = bot.entity.position;
        const horizontal = Math.round(Math.hypot(x - pos.x, z - pos.z));
        const vertical = Math.round(y - pos.y);
        const height = vertical === 0 ? 'level with you' : `${Math.abs(vertical)} blocks ${vertical > 0 ? 'above' : 'below'} you`;
        return `You are at ${pos.floored()}, the goal is ${horizontal} blocks away horizontally and ${height}`;
    };
    
    try {
        const horizontal = () => Math.hypot(x - bot.entity.position.x, z - bot.entity.position.z);
        const above = () => bot.entity.position.y - y;
        const inLiquid = () => [0, 1].some(dy => {
            const b = queryBlock(bot, bot.entity.position.offset(0, dy, 0));
            return isWaterBlock(b) || b?.name === 'lava';
        });
        const isDryHere = () => {
            if (inLiquid() || !bot.entity.onGround) return false;
            const f = bot.entity.position.floored();
            for (let dx = -1; dx <= 1; dx++)
                for (let dz = -1; dz <= 1; dz++)
                    for (let dy = -1; dy <= 1; dy++) {
                        const b = queryBlock(bot, f.offset(dx, dy, dz));
                        if (isWaterBlock(b) || b?.name === 'lava') return false;
                    }
            return true;
        };
        const isUnderground = () => {
            const f = bot.entity.position.floored();
            for (let dy = 2; dy <= 12; dy++) {
                const b = queryBlock(bot, f.offset(0, dy, 0));
                if (b && b.boundingBox === 'block' && !/leaves|_log$|_stem$/.test(b.name)) return true;
            }
            return false;
        };
        const waterBelow = (pos) => {
            const f = pos.floored();
            for (let dx = -2; dx <= 2; dx++)
                for (let dz = -2; dz <= 2; dz++)
                    for (let dy = -1; dy >= -5; dy--)
                        if (isWaterBlock(queryBlock(bot, f.offset(dx, dy, dz)))) return true;
            return false;
        };
        // the way to a goal far below, when the search finds none: down a staircase dug where that is safe, and where
        // it is not (a cave, lava, water) by shifting past flooded caves or stepping down through dry caves.
        // as long as either gets lower or bypasses a wet roof. then the search has only the last blocks to do
        const pathSubmergedRun = (nodes) => {
            if (!Array.isArray(nodes)) return 0;
            let run = 0, worst = 0;
            for (const n of nodes) {
                const head = queryBlock(bot, new Vec3(Math.floor(n.x), Math.floor(n.y) + 1, Math.floor(n.z)));
                if (isWaterBlock(head)) { if (++run > worst) worst = run; }
                else run = 0;
            }
            return worst;
        };
        const descend = async () => {
            if (inLiquid() && !bot.entity.isInLava) {
                await swimToSurface(bot, 10);
            }
            // the staircase starts on dry ground: the column over the goal is often a lake, and there the bot
            // would only float, or dive for a path under water. if already underground on dry ground near the
            // column, dig down right from here instead of climbing up to another ledge
            const dryNow = isDryHere();
            if (!dryNow || !isUnderground() || horizontal() > 24) {
                const spot = dryGroundToward(bot, x, z, 40, dryNow ? 4 : 16);
                if (spot && spot.distanceTo(bot.entity.position) > 2) {
                    try {
                        await goToGoal(bot, new pf.goals.GoalNear(spot.x, spot.y, spot.z, 0));
                    } catch (spot_err) {
                        if (bot.interrupt_code) throw spot_err;
                    }
                }
            }
            // a bot in cave water is not left there: digDownToward takes it out to dry ground itself, once a call
            let bypasses = 0;
            for (let round = 0; round < 10 && above() > 8 && !bot.interrupt_code; round++) {
                const y_before = bot.entity.position.y;
                const pos_before = bot.entity.position.clone();
                await digDownToward(bot, x, y, z);
                if (above() <= 8 || bot.interrupt_code || inLiquid()) break;
                const pos = bot.entity.position;
                if (waterBelow(pos)) {
                    // flooded cave directly below: do NOT dive into it. shift horizontally to a dry column
                    // at the current level and resume digging down beside the flooded cave
                    if (bypasses >= 2) break;
                    bypasses++;
                    const f = pos.floored();
                    const candidates = [
                        [14, 0], [-14, 0], [0, 14], [0, -14],
                        [12, 12], [12, -12], [-12, 12], [-12, -12]
                    ].map(([dx, dz]) => {
                        const tx = f.x + dx, tz = f.z + dz;
                        let wetCount = 0;
                        for (let ox = -1; ox <= 1; ox++)
                            for (let oz = -1; oz <= 1; oz++)
                                for (let oy = -1; oy >= -5; oy--)
                                    if (isWaterBlock(queryBlock(bot, new Vec3(tx + ox, f.y + oy, tz + oz)))) wetCount++;
                        const distGoal = Math.hypot(tx - x, tz - z);
                        return { tx, tz, wetCount, distGoal };
                    }).sort((a, b) => a.wetCount - b.wetCount || a.distGoal - b.distGoal);
                    let shifted = false;
                    for (const c of candidates.slice(0, 3)) {
                        if (bot.interrupt_code) break;
                        const beforeShift = bot.entity.position.clone();
                        try {
                            await goToGoal(bot, new pf.goals.GoalNear(c.tx, f.y, c.tz, 2));
                        } catch (shift_err) {
                            if (bot.interrupt_code) throw shift_err;
                        }
                        if (!inLiquid() && bot.entity.position.xzDistanceTo(beforeShift) >= 6) {
                            shifted = true;
                            break;
                        }
                    }
                    if (!shifted) break;
                    continue;
                }
                const reach = Math.min(1, 8 / Math.max(horizontal(), 1));
                const step_down = Math.min(10, above());
                try {
                    await goToGoal(bot, new pf.goals.GoalNear(pos.x + (x - pos.x) * reach, pos.y - step_down, pos.z + (z - pos.z) * reach, 3));
                } catch (step_err) {
                    if (bot.interrupt_code) throw step_err;
                }
                if (bot.entity.position.y > y_before - 3 && bot.entity.position.xzDistanceTo(pos_before) < 6) break;
            }
        };
        let descended = false;
        try {
            // far below and not far off: ask the search once, briefly. with no path, or a path that dives
            // further under water than one breath can cover, dig down in dry rock instead of diving into a flooded cave
            if (above() > 16 && horizontal() <= 48 && bot.game?.gameMode !== 'creative') {
                const quick = await searchPath(bot, new pf.Movements(bot), new pf.goals.GoalNear(x, y, z, min_distance), 1500);
                const tooWet = quick?.status === 'success' && pathSubmergedRun(quick.path) > 12;
                if ((quick?.status !== 'success' || tooWet) && !bot.interrupt_code) {
                    log(bot, tooWet ? `The way down dives too far under water, digging down in dry rock instead.` : `No path all the way down, digging down toward it in steps.`);
                    descended = true;
                    await descend();
                }
            }
            await goToGoal(bot, new pf.goals.GoalNear(x, y, z, min_distance));
        } catch (err) {
            // a far away goal, especially one underground, can be too much for a single path search.
            // cover the distance in shorter hops that only aim for the right x and z, then try for the exact spot again.
            const far = horizontal() > 32;
            // a goal far below is the same: the search does not get through that much rock in its time
            const deep = above() > 8 && bot.game?.gameMode !== 'creative' && !descended;
            if ((!far && !deep) || bot.interrupt_code) throw err;
            if (far) {
                log(bot, `No path all the way there yet (${err.message}), traveling closer in shorter hops.`);
                try {
                    await travelInHops(bot, x, z, 16);
                } catch (hop_err) {
                    if (!deep || bot.interrupt_code) throw hop_err;
                }
            }
            if (deep && above() > 8) {
                log(bot, `No path all the way down yet (${err.message}), digging down toward it in steps.`);
                await descend();
            }
            await goToGoal(bot, new pf.goals.GoalNear(x, y, z, min_distance));
        }
        const distance = bot.entity.position.distanceTo(target);
        if (distance <= min_distance+1) {
            log(bot, `You have reached at ${x}, ${y}, ${z}.`);
            return true;
        }
        else {
            log(bot, `Unable to reach ${x}, ${y}, ${z}. ${whereAmI()}.`);
            return false;
        }
    } catch (err) {
        log(bot, `Pathfinding stopped: ${err.message}. ${whereAmI()}.`);
        return false;
    } finally {
        clearInterval(progressInterval);
    }
}

async function travelInHops(bot, x, z, stop_within) {
    /**
     * Walk toward the given x and z in hops of a few dozen blocks, at whatever height the terrain allows.
     * Tries going around when the way straight ahead is blocked. Throws if it stops making progress.
     **/
    const hop_length = 40;
    const distanceLeft = () => Math.hypot(x - bot.entity.position.x, z - bot.entity.position.z);
    let best = distanceLeft();
    let hops_without_progress = 0;
    while (distanceLeft() > stop_within) {
        const start = bot.entity.position.clone();
        const heading = Math.atan2(z - start.z, x - start.x);
        const length = Math.min(hop_length, distanceLeft());
        let moved = false;
        for (const turn of [0, 45, -45, 90, -90]) {
            const angle = heading + turn * Math.PI / 180;
            const goal = new pf.goals.GoalNearXZ(start.x + Math.cos(angle) * length, start.z + Math.sin(angle) * length, 3);
            try {
                await goToGoal(bot, goal);
            } catch (err) {
                if (bot.interrupt_code) throw err;
            }
            // getting most of the way counts, the next hop starts from wherever this one ended
            if (bot.entity.position.xzDistanceTo(start) > length / 2) {
                moved = true;
                break;
            }
        }
        if (bot.interrupt_code) throw new Error('Interrupted');
        hops_without_progress = distanceLeft() < best - 8 ? 0 : hops_without_progress + 1;
        best = Math.min(best, distanceLeft());
        if (!moved || hops_without_progress >= 3) {
            throw new Error(`Could not find a way past ${bot.entity.position.floored()}`);
        }
    }
}

function dryGroundToward(bot, x, z, radius = 40, max_up = 12) {
    /**
     * A place to start digging down toward x, z: the standing spot nearest to that column, on ground with no
     * water or lava in it or around it. The column itself is often under a lake (obsidian, ore under a river).
     * @returns {Vec3|null} the block the feet would be in, or null when no such ground is loaded near there.
     **/
    const here = bot.entity.position.floored();
    const wet = (block) => !block || block.name === 'lava' || isWaterBlock(block);
    const noGround = (block) => !block || block.boundingBox !== 'block' || /leaves|_log$|_stem$|mushroom_block|bamboo/.test(block.name);
    let best = null;
    let best_distance = Infinity;
    for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
            const px = Math.floor(x) + dx, pz = Math.floor(z) + dz;
            const distance = Math.hypot(dx, dz) + 0.25 * Math.hypot(px - here.x, pz - here.z);
            if (distance >= best_distance || Math.hypot(px - here.x, pz - here.z) > 64) continue;
            for (let py = here.y + max_up; py >= here.y - 12; py--) {
                const ground = queryBlock(bot, new Vec3(px, py, pz));
                if (!ground) break;
                if (wet(ground)) break; // water or lava on top: not here
                if (noGround(ground)) continue;
                const feet = queryBlock(bot, new Vec3(px, py + 1, pz));
                const head = queryBlock(bot, new Vec3(px, py + 2, pz));
                if (!feet || !head || feet.boundingBox === 'block' || head.boundingBox === 'block') break;
                let dry = true;
                for (let ox = -2; ox <= 2 && dry; ox++)
                    for (let oz = -2; oz <= 2 && dry; oz++)
                        for (let oy = -2; oy <= 1 && dry; oy++)
                            if (wet(queryBlock(bot, new Vec3(px + ox, py + oy, pz + oz)))) dry = false;
                if (dry) {
                    best = new Vec3(px, py + 1, pz);
                    best_distance = distance;
                }
                break;
            }
        }
    }
    return best;
}

async function digDownToward(bot, x, y, z, stop_above = 3) {
    /**
     * Get down toward a place far below when no path to it can be found: a staircase, dug one step at a time. A
     * step goes one block over and one down. Its cells are opened from the top down, so each is seen before the one
     * under it is opened, and the bot steps down only onto ground it has seen: this works when the bot knows only
     * what it touches and sees. A cell is not opened where liquid is known to touch it, and a step whose opened
     * cells show water or lava beside them is not taken. Where no step goes down, the bot steps over one block at
     * the same level, preferring columns that can go down from there and never revisiting columns at that level.
     * Ends stop_above blocks over the place, or where it can get no further. Throws nothing but interrupts.
     * @returns {Promise<number>} how many blocks lower the bot is.
     **/
    const start_y = bot.entity.position.y;
    const held_types = () => bot.inventory.items().map(item => item.type);
    // known liquid. a cell the bot can't see, behind rock, is not taken for liquid: it shows once the cell beside it is open
    const isLiquid = (block) => !!block && (block.name === 'lava' || isWaterBlock(block));
    const isEmpty = (block) => block && block.boundingBox !== 'block' && !isLiquid(block);
    const isGround = (block) => block && block.boundingBox === 'block' && !['magma_block', 'cactus', 'campfire', 'soul_campfire', 'pointed_dripstone'].includes(block.name);
    const isGravity = (block) => !!block && /sand$|gravel|concrete_powder/.test(block.name);
    const sides = [new Vec3(0, 1, 0), new Vec3(0, -1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
    const horizSides = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
    const wetBeside = (position) => sides.some(side => isLiquid(queryBlock(bot, position.plus(side))));
    // may this cell be opened: seen, nothing liquid known against it, and a block the bot's tools can take in reasonable time
    const no_tool = new Set(); // what this step could not open for want of a tool
    const canOpen = (position) => {
        const block = queryBlock(bot, position);
        if (!block || isLiquid(block)) return false;
        if (wetBeside(position)) return false;
        if (block.boundingBox !== 'block') return true;
        if (!block.diggable || block.hardness < 0 || block.hardness > 10) return false; // bedrock, obsidian in the way
        const types = held_types();
        if (!block.harvestTools || types.some(type => block.harvestTools[type])) return true;
        no_tool.add(block.name);
        return false;
    };
    // what is under a cell: how far a bot standing in it would fall, -1 when that is not onto safe ground, and null
    // while the bot hasn't seen what is under it
    const dropUnder = (position, max_drop) => {
        for (let drop = 0; drop <= max_drop; drop++) {
            const block = queryBlock(bot, position.offset(0, -drop - 1, 0));
            if (!block) return null;
            if (isGround(block)) {
                // ensure the landing cell itself does not have lava right beside it
                const land = position.offset(0, -drop, 0);
                if (horizSides.some(s => queryBlock(bot, land.plus(s))?.name === 'lava')) return -1;
                return drop;
            }
            if (!isEmpty(block)) return -1;
        }
        return -1;
    };
    const open = async (position) => {
        for (let tries = 0; tries < 8; tries++) { // gravel and sand fall into the cell again
            const block = queryBlock(bot, position);
            if (!block || bot.interrupt_code) return false;
            if (block.boundingBox !== 'block') return true;
            if (!canOpen(position)) return false;
            const gravityAbove = isGravity(queryBlock(bot, position.offset(0, 1, 0)));
            try {
                await bot.tool.equipForBlock(block);
                await bot.dig(block, true);
            } catch (err) {
                return false;
            }
            // falling gravel/sand takes ~250-350ms to drop 1 block and solidify; wait long enough so it doesn't bury us
            // (y1c) nothing over it that falls: no wait
            if (gravityAbove) await new Promise(resolve => setTimeout(resolve, 350));
        }
        return queryBlock(bot, position)?.boundingBox !== 'block';
    };
    // walk to the middle of a cell beside or under the bot, by the controls: a path search for one step costs seconds
    const moveInto = async (cell, max_ms = 2500) => {
        const centre = cell.offset(0.5, 0, 0.5);
        const begin = Date.now();
        while (Date.now() - begin < max_ms && !bot.interrupt_code) {
            const pos = bot.entity.position;
            const off = Math.hypot(centre.x - pos.x, centre.z - pos.z);
            if (off < 0.2) break;
            await bot.lookAt(new Vec3(centre.x, pos.y + 1.62, centre.z), true);
            bot.setControlState('forward', true);
            bot.setControlState('sneak', off < 0.6); // slowly at the end, so it does not run past
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        bot.setControlState('forward', false);
        bot.setControlState('sneak', false);
        // let it land
        const land = Date.now();
        while (!bot.entity.onGround && Date.now() - land < 3000 && !bot.interrupt_code)
            await new Promise(resolve => setTimeout(resolve, 50));
        const feet = bot.entity.position.floored();
        return feet.x === cell.x && feet.z === cell.z;
    };
    // escape a flooded 1-wide shaft by digging a dry 2-high alcove into a side wall 1 block above the water surface
    const digOutOfFloodedShaft = async () => {
        const f = bot.entity.position.floored();
        if (isLiquid(queryBlock(bot, f.offset(0, 1, 0)))) return false; // head is still underwater
        const dirs = [...horizSides].sort((a, b) => Math.hypot(f.x + a.x - x, f.z + a.z - z) - Math.hypot(f.x + b.x - x, f.z + b.z - z));
        for (const dir of dirs) {
            const ledge = f.plus(dir).offset(0, 1, 0);
            const head = ledge.offset(0, 1, 0);
            const floor = f.plus(dir);
            if (!isGround(queryBlock(bot, floor)) || !canOpen(ledge) || !canOpen(head)) continue;
            if (!await open(head) || !await open(ledge)) continue;
            // swim-jump onto the newly dug dry ledge above the water
            const centre = ledge.offset(0.5, 0.5, 0.5);
            const begin = Date.now();
            while (Date.now() - begin < 2500 && !bot.interrupt_code) {
                if (!bot.entity.isInWater && bot.entity.onGround && bot.entity.position.y >= ledge.y - 0.1) break;
                await bot.lookAt(centre, true);
                bot.setControlState('forward', true);
                bot.setControlState('jump', true);
                await new Promise(resolve => setTimeout(resolve, 80));
            }
            bot.setControlState('forward', false);
            bot.setControlState('jump', false);
            if (!bot.entity.isInWater && bot.entity.onGround) return true;
        }
        return false;
    };
    // The cells a step into the column beside the feet opens, from the top down: the one at head height, which the
    // body passes through, the one at the feet, and for a step down the one under that, where the feet end up.
    const stepCells = (feet, dir, down) => {
        const cell = feet.plus(dir);
        return down ? [cell.offset(0, 1, 0), cell, cell.offset(0, -1, 0)] : [cell.offset(0, 1, 0), cell];
    };
    // Could this step be taken, from what the bot knows before it digs? A cell it hasn't seen yet is no reason not
    // to: it is looked at when the cell over it is open.
    const mayStep = (cells, max_drop) => cells.every(cell => {
        const block = queryBlock(bot, cell);
        return !block || isEmpty(block) || canOpen(cell);
    }) && dropUnder(cells[cells.length - 1], max_drop) !== -1;
    // Take one step: open its cells from the top down, check what that showed, and walk in.
    const takeStep = async (feet, dir, down, max_drop) => {
        const cells = stepCells(feet, dir, down);
        for (let tries = 0; tries < 3; tries++) {
            for (const cell of cells) if (!await open(cell)) return false;
            if (cells.every(cell => isEmpty(queryBlock(bot, cell)))) break;
            await new Promise(resolve => setTimeout(resolve, 350)); // something fell in: let it land, then dig it again
        }
        if (bot.interrupt_code || !cells.every(cell => isEmpty(queryBlock(bot, cell)))) return false;
        // what is around the open cells shows now. liquid there would follow the bot in
        if (cells.some(wetBeside)) return false;
        if ((dropUnder(cells[cells.length - 1], max_drop) ?? -1) < 0) return false;
        return await moveInto(feet.plus(dir)) && bot.entity.position.y < feet.y + (down ? -0.5 : 0.5);
    };

    bot.pathfinder.stop();
    let left_water = false; // the bot was taken out of water to dry ground, which is tried once
    let sidesteps = 0; // in a row, without getting lower
    let visited = new Set(); // columns already visited at this y level
    let visited_y = null;
    let off_ground_since = 0;
    let reason = 'reached the level of the goal';
    while (!bot.interrupt_code) {
        const feet = bot.entity.position.floored();
        if (feet.y <= y + stop_above) break;
        no_tool.clear();
        if (isLiquid(queryBlock(bot, feet)) || isLiquid(queryBlock(bot, feet.offset(0, 1, 0)))) {
            // in cave water or a flooded shaft, a staircase can not be dug. get out of the water first:
            // surface -> dry ground -> bank -> dig a dry alcove above the water surface
            const in_lava = [0, 1].some(dy => queryBlock(bot, feet.offset(0, dy, 0))?.name === 'lava');
            if (!left_water && !in_lava) {
                left_water = true;
                await swimToSurface(bot, 10);
                const dry = dryGroundToward(bot, x, z, 28, 24);
                if (dry && !bot.interrupt_code) {
                    try {
                        await goToGoal(bot, new pf.goals.GoalNear(dry.x, dry.y, dry.z, 0));
                    } catch (dry_err) { /* the bank and alcove are tried next */ }
                }
                if (bot.entity.isInWater && !bot.interrupt_code) await swimToShore(bot);
                if ((bot.entity.isInWater || isLiquid(queryBlock(bot, bot.entity.position.floored()))) && !bot.interrupt_code) {
                    await digOutOfFloodedShaft();
                }
                const nowFeet = bot.entity.position.floored();
                if (!bot.entity.isInWater && !isLiquid(queryBlock(bot, nowFeet)) && !bot.interrupt_code) {
                    visited.clear();
                    visited_y = null;
                    continue;
                }
            }
            reason = 'the bot is in liquid';
            break;
        }
        // a step starts from the ground. on a ladder, vines or scaffolding the bot may never land: it is not waited for long
        if (!bot.entity.onGround) {
            if (!off_ground_since) off_ground_since = Date.now();
            if (Date.now() - off_ground_since > 3000) {
                reason = 'the bot is not standing on the ground';
                break;
            }
            await new Promise(resolve => setTimeout(resolve, 25)); // (y1c) was 100: looked at every half tick, the next block starts as the bot lands
            continue;
        }
        off_ground_since = 0;
        if (visited_y !== feet.y) {
            visited.clear();
            visited_y = feet.y;
        }
        visited.add(`${feet.x},${feet.z}`);
        // a step down: toward the place, and the fewer blocks to dig the better. near the place that turns the
        // staircase back on itself, two blocks a step instead of three. wet columns last
        const digsFor = (cells) => cells.filter(cell => !isEmpty(queryBlock(bot, cell))).length;
        const wetUnder = (cell) => isLiquid(queryBlock(bot, cell.offset(0, -1, 0))) || isLiquid(queryBlock(bot, cell.offset(0, -2, 0)));
        const scoreDown = (dir) => {
            const cell = feet.plus(dir);
            return Math.hypot(cell.x - x, cell.z - z) + 0.75 * digsFor(stepCells(feet, dir, true)) + (wetUnder(cell) ? 500 : 0);
        };
        let stepped = false;
        const downs = horizSides.filter(dir => mayStep(stepCells(feet, dir, true), 2)).sort((a, b) => scoreDown(a) - scoreDown(b));
        for (const dir of downs) {
            if (await takeStep(feet, dir, true, 2)) {
                stepped = true;
                break;
            }
            if (bot.interrupt_code) break;
        }
        if (stepped) {
            sidesteps = 0;
            visited.clear();
            continue;
        }
        if (bot.interrupt_code) break;
        // not here: one block over, preferring a column that can go down from there, avoiding wet roofs and visited cells
        if (sidesteps >= 24) {
            reason = 'no safe way further down was found from here';
            if (no_tool.size) reason += `, and you have no tool that can mine ${[...no_tool].join(', ')}`;
            break;
        }
        const scoreLevel = (dir) => {
            const cell = feet.plus(dir);
            const canGoDown = horizSides.some(next => mayStep(stepCells(cell, next, true), 2));
            const dist = Math.hypot(cell.x - x, cell.z - z);
            return (canGoDown ? 0 : 1000) + (wetUnder(cell) ? 500 : 0) + dist;
        };
        const levels = horizSides
            .filter(dir => !visited.has(`${feet.x + dir.x},${feet.z + dir.z}`) && mayStep(stepCells(feet, dir, false), 3))
            .sort((a, b) => scoreLevel(a) - scoreLevel(b));
        for (const dir of levels) {
            if (await takeStep(feet, dir, false, 3)) {
                stepped = true;
                break;
            }
            if (bot.interrupt_code) break;
        }
        if (!stepped) {
            reason = no_tool.size ? `you have no tool that can mine ${[...no_tool].join(', ')}` : 'lava, water or a drop is on every side';
            break;
        }
        sidesteps = bot.entity.position.y < feet.y ? 0 : sidesteps + 1;
    }
    if (bot.interrupt_code) reason = 'interrupted';
    const lower = Math.round(start_y - bot.entity.position.y);
    log(bot, `Dug down ${lower} blocks to ${bot.entity.position.floored()} (${reason}).`);
    console.log(`${bot.username}: dug down ${lower} blocks to ${bot.entity.position.floored()} toward (${x}, ${y}, ${z}): ${reason}`);
    return lower;
}

export async function goToNearestBlock(bot, blockType,  min_distance=2, range=64) {
    assertActionOwner(bot);
    /**
     * Navigate to the nearest block of the given type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} blockType, the type of block to navigate to.
     * @param {number} min_distance, the distance to keep from the block. Defaults to 2.
     * @param {number} range, the range to look for the block. Defaults to 64.
     * @returns {Promise<boolean>} true if the block was reached, false otherwise.
     * @example
     * await skills.goToNearestBlock(bot, "oak_log", 64, 2);
     * **/
    const MAX_RANGE = 512;
    if (range > MAX_RANGE) {
        log(bot, `Maximum search range capped at ${MAX_RANGE}. `);
        range = MAX_RANGE;
    }
    let block;
    if (blockType === 'water' || blockType === 'lava') {
        let blocks = world.getNearestBlocksWhere(bot, block => block.name === blockType && block.metadata === 0, range, 1);
        if (blocks.length === 0) {
            log(bot, `Could not find any source ${blockType} in ${range} blocks, looking for uncollectable flowing instead...`);
            blocks = world.getNearestBlocksWhere(bot, block => block.name === blockType, range, 1);
        }
        block = blocks[0];
    }
    else {
        // not one beside where the bot died a short while ago: it would walk into the same trap
        let left = 0;
        block = world.getNearestBlocksWhere(bot, candidate => {
            if (candidate.name !== blockType) return false;
            if (candidate.position && nearRecentDeath(bot, candidate.position)) { left++; return false; }
            return true;
        }, range, 1)[0];
        if (!block && left > 0) {
            log(bot, `The only ${blockType} in ${range} blocks is near where you died or twice ran out of air a short while ago, and was left alone.`);
            return false;
        }
    }
    if (!block) {
        log(bot, `Could not find any ${blockType} in ${range} blocks.`);
        return false;
    }
    headFor(bot, block.position);
    reserveBlocks(bot, [blockType]);
    log(bot, `Found ${blockType} at ${block.position}. Navigating...`);
    const reached = await goToPosition(bot, block.position.x, block.position.y, block.position.z, min_distance);
    reserveBlocks(bot, [blockType], 1);
    return reached;
}

export async function goToNearestEntity(bot, entityType, min_distance=2, range=64) {
    assertActionOwner(bot);
    /**
     * Navigate to the nearest entity of the given type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} entityType, the type of entity to navigate to.
     * @param {number} min_distance, the distance to keep from the entity. Defaults to 2.
     * @param {number} range, the range to look for the entity. Defaults to 64.
     * @returns {Promise<boolean>} true if the entity was reached, false otherwise.
     **/
    let entity = world.getNearestEntityWhere(bot, entity => entity.name === entityType, range);
    if (!entity) {
        log(bot, `Could not find any ${entityType} in ${range} blocks.`);
        return false;
    }
    let distance = bot.entity.position.distanceTo(entity.position);
    log(bot, `Found ${entityType} ${distance} blocks away.`);
    return await goToPosition(bot, entity.position.x, entity.position.y, entity.position.z, min_distance);
}

export async function goToPlayer(bot, username, distance=3) {
    assertActionOwner(bot);
    /**
     * Navigate to the given player.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} username, the username of the player to navigate to.
     * @param {number} distance, the goal distance to the player.
     * @returns {Promise<boolean>} true if the player was found, false otherwise.
     * @example
     * await skills.goToPlayer(bot, "player");
     **/
    if (bot.username === username) {
        log(bot, `You are already at ${username}.`);
        return true;
    }
    if (modeIsOn(bot, 'cheat')) {
        bot.chat('/tp @s ' + username);
        log(bot, `Teleported to ${username}.`);
        return true;
    }

    pauseMode(bot, 'self_defense');
    pauseMode(bot, 'aggression');
    pauseMode(bot, 'cowardice');
    let player = world.getPlayerEntity(bot, username);
    if (!player) {
        log(bot, `Could not find ${username}.`);
        return false;
    }

    distance = Math.max(distance, 0.5);
    const goal = new pf.goals.GoalFollow(player, distance);

    // Only a walk that got there is reported as reaching the player. A walk that found no way says so; a
    // stop during the walk still stops the skill.
    let reached;
    try {
        reached = await goToGoal(bot, goal, true);
    } catch (err) {
        assertActionOwner(bot);
        log(bot, `Could not reach ${username}: ${err.message}`);
        return false;
    }
    if (!reached) {
        log(bot, `Could not reach ${username}.`);
        return false;
    }
    log(bot, `You have reached ${username}.`);
    return true;
}


// How long followPlayer waits for a player who is online but out of view to come into view.
const FOLLOW_WAIT_MS = 15000;

export async function followPlayer(bot, username, distance=4, seconds=-1) {
    assertActionOwner(bot);
    /**
     * Follow the given player for a number of seconds or until interrupted.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} username, the username of the player to follow.
     * @param {number} distance, the distance to keep from the player. Defaults to 4.
     * @param {number} seconds, how long to follow for. Defaults to -1, which is until interrupted.
     * @returns {Promise<boolean>} true if the player was followed to the end, false if interrupted or not found.
     * @example
     * await skills.followPlayer(bot, "player");
     * await skills.followPlayer(bot, "player", 3, 60);
     **/
    // Give an online player time to come into the bot's view.
    let player = world.getPlayerEntity(bot, username);
    for (let waited = 0; !player && world.getPlayerEntry(bot, username) && waited < FOLLOW_WAIT_MS && !bot.interrupt_code; waited += 500) {
        await new Promise(resolve => setTimeout(resolve, 500));
        player = world.getPlayerEntity(bot, username);
    }
    assertActionOwner(bot);
    if (!player) {
        if (world.getPlayerEntry(bot, username))
            log(bot, `${username} is too far away to see. Ask them to come closer, or go to their coordinates.`);
        else
            log(bot, `${username} is not online.`);
        return false;
    }

    // One follow loop for players and mobs alike: it keeps up with them as they go in and out of view, and picks
    // up what lies near the bot while it is up with them.
    return await followEntity(bot, () => world.getPlayerEntity(bot, username), distance, seconds, `player ${username}`);
}


export async function itemToCollect(bot, memory, wait = 2) {
    const item = world.getNearestEntityWhere(bot, entity => entity.name === 'item' && !gaveUpOn(bot, entity), 8);
    if (item && item !== memory.prev_item && await world.isClearPath(bot, item) && bot.inventory.emptySlotCount() > 1) {
        if (memory.noticed_at === undefined || memory.noticed_at === -1) memory.noticed_at = Date.now();
        if (Date.now() - memory.noticed_at > wait * 1000) {
            memory.prev_item = item;
            memory.noticed_at = -1;
            return item;
        }
    }
    else memory.noticed_at = -1;
    return null;
}

export async function followEntity(bot, target, distance=4, seconds=-1, label=null) {
    /**
     * Follow an entity, a mob or a player, for a number of seconds or until interrupted. It ends when interrupted:
     * it does not take itself up again.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {Entity|Function} target, the entity to follow, or a function that returns it each time it is asked:
     * an entity that goes out of sight is gone, and is a new entity when it is back.
     * @param {number} distance, the distance to keep from it. Defaults to 4.
     * @param {number} seconds, how long to follow for. Defaults to -1, which is until interrupted.
     * @param {string} label, what to call it in the log. Defaults to the entity's name.
     * @returns {Promise<boolean>} true if it was followed to the end, false if it was stopped, not there or lost.
     * @example
     * await skills.followEntity(bot, world.getNearestEntityWhere(bot, entity => entity.name === 'cow', 32), 3, 60);
     **/
    const find = typeof target === 'function' ? target : () => {
        if (!target) return null;
        return world.getNearbyEntities(bot, 128).includes(target) ? target : null;
    };
    let entity = find();
    if (!entity) {
        log(bot, `Could not find ${label ?? 'that entity'} to follow.`);
        return false;
    }
    const name = label ?? `${entity.username ?? entity.name} (entity ${entity.id})`;
    const is_player = entity.type === 'player' && !!entity.username;

    const move = new pf.Movements(bot);
    move.digCost = 10;
    bot.pathfinder.setMovements(move);
    let doorCheckInterval = startDoorInterval(bot);

    bot.pathfinder.setGoal(new pf.goals.GoalFollow(entity, distance), true);
    log(bot, `You are now actively following ${name}${seconds === -1 ? '' : ` for ${seconds} seconds`}.`);

    const start = Date.now();
    let lost_at = 0;
    let standing_far = 0;
    let found = true;
    // item_collecting only runs for an idle bot, so a following one picks up here, if that mode is switched on:
    // by the mode's own rule (itemToCollect), and only while it is up with the one it follows
    const collecting = {};
    try {
        while (!bot.interrupt_code && (seconds === -1 || Date.now() - start < seconds * 1000)) {
            await new Promise(resolve => setTimeout(resolve, 500));
            // interrupted while waiting: no new goal is set, or the bot would go on following under whatever interrupted it
            if (bot.interrupt_code) break;
            // (y2d) The one followed is an entity, and that entity is gone for good when it goes out of sight: when
            // it dies, is teleported, or gets far ahead. Back in sight it is a new one. The goal held the old one,
            // so the bot stood where it last saw it for as long as the command ran, and said it was following.
            const seen = find();
            if (seen && seen !== entity) {
                entity = seen;
                bot.pathfinder.setGoal(new pf.goals.GoalFollow(entity, distance), true);
            }
            if (seen) lost_at = 0;
            else {
                if (!lost_at) {
                    // on to where it was last seen: from there it is often in sight again
                    lost_at = Date.now();
                    const last = entity.position;
                    bot.pathfinder.setGoal(new pf.goals.GoalNear(last.x, last.y, last.z, 1));
                }
                else if (Date.now() - lost_at > 20000) {
                    log(bot, `Lost sight of ${name} 20 seconds ago near ${entity.position.floored()} and stopped following: it is too far away to see, or gone.`);
                    found = false;
                    break;
                }
                continue;
            }
            const distance_from_entity = bot.entity.position.distanceTo(entity.position);
            // (y2d) GoalFollow asks for a new path only once the one followed is more than `distance` from where the
            // last path led. So a bot whose path ended, or failed, short of one who then stood still stayed where it
            // was: up to twice the distance away, or on the wrong side of a door. Standing a second too far away, it asks again
            if (distance_from_entity > distance + 1 && !(bot.pathfinder.isMoving?.() ?? false)) {
                if (++standing_far >= 2) {
                    standing_far = 0;
                    bot.pathfinder.setGoal(new pf.goals.GoalFollow(entity, distance), true);
                }
            }
            else standing_far = 0;

            const teleport_distance = 100;
            const nearby_distance = distance + 2;

            // what lies near is picked up, as the idle bot does it, when the one followed is close: not on the way to it
            if (!modeIsOn(bot, 'item_collecting') || distance_from_entity > nearby_distance) collecting.noticed_at = -1;
            else if (await itemToCollect(bot, collecting, 2)) {
                await pickupNearbyItems(bot);
                if (bot.interrupt_code) break;
                bot.pathfinder.setMovements(move);
                bot.pathfinder.setGoal(new pf.goals.GoalFollow(entity, distance), true);
            }

            if (is_player && distance_from_entity > teleport_distance && modeIsOn(bot, 'cheat')) {
                // teleport with cheat mode
                await goToPlayer(bot, entity.username);
            }
            // stopped during one of the waits: the modes now belong to whatever stopped it
            if (bot.interrupt_code) break;

            if (distance_from_entity <= nearby_distance) {
                clearInterval(doorCheckInterval);
                doorCheckInterval = null;
                pauseMode(bot, 'unstuck');
                pauseMode(bot, 'elbow_room');
            }
            else {
                if (!doorCheckInterval) {
                    doorCheckInterval = startDoorInterval(bot);
                }
                unpauseMode(bot, 'unstuck');
                unpauseMode(bot, 'elbow_room');
            }
        }
    } finally {
        clearInterval(doorCheckInterval);
        // the goal follows for as long as it is set: taken away here, whatever ended the following
        bot.pathfinder.setGoal(null);
        // A follow that ran its course gives back the modes it paused. A stopped one leaves them: the action
        // manager unpauses them when it stops the action, and by the time this runs the next action may have
        // paused them for itself.
        if (!bot.interrupt_code) {
            unpauseMode(bot, 'unstuck');
            unpauseMode(bot, 'elbow_room');
        }
    }
    if (found && !bot.interrupt_code) log(bot, `Followed ${name} for ${Math.round((Date.now() - start) / 1000)} seconds.`);
    return found && !bot.interrupt_code;
}



export async function escapeLava(bot, max_ms = 5000) {
    assertActionOwner(bot);
    /**
     * Gets the bot out of lava it is standing or swimming in, by the controls and at once: a path search takes
     * longer than lava leaves. It swims up and makes for the nearest unobstructed dry block it can stand on,
     * preferring cardinal ledges over diagonal corners and switching targets if stuck against a wall.
     * @returns {Promise<boolean>} true when the bot is out of the lava.
     **/
    const inLava = () => {
        if (bot.entity?.isInLava) return true;
        const p = bot.entity.position;
        return [0, 1].some(dy => queryBlock(bot, p.offset(0, dy, 0))?.name === 'lava');
    };
    if (!inLava()) return true;
    const hot = (block) => !block || block.name === 'lava' || block.name === 'fire' || block.name === 'magma_block';
    const open = (block) => block && block.boundingBox !== 'block' && !hot(block);
    const solid = (pos) => queryBlock(bot, pos)?.boundingBox === 'block';
    const landing = (tried) => {
        const here = bot.entity.position.floored();
        let best = null, best_cost = Infinity;
        for (let dx = -5; dx <= 5; dx++) for (let dz = -5; dz <= 5; dz++) for (let dy = 2; dy >= -2; dy--) {
            if (dx === 0 && dz === 0) continue;
            const spot = here.offset(dx, dy, dz);
            if (tried.has(spot.toString())) continue;
            const ground = queryBlock(bot, spot.offset(0, -1, 0));
            if (!ground || ground.boundingBox !== 'block' || hot(ground)) continue;
            if (!open(queryBlock(bot, spot)) || !open(queryBlock(bot, spot.offset(0, 1, 0)))) continue;
            // diagonal corners where both cardinal neighbors are solid walls trap the bot in the corner
            let blocked = false;
            const checkY = Math.max(here.y, spot.y);
            if (dx !== 0 && dz !== 0 && Math.abs(dx) <= 1 && Math.abs(dz) <= 1) {
                const c1 = solid(new Vec3(here.x + dx, checkY, here.z)) || solid(new Vec3(here.x + dx, checkY + 1, here.z));
                const c2 = solid(new Vec3(here.x, checkY, here.z + dz)) || solid(new Vec3(here.x, checkY + 1, here.z + dz));
                if (c1 && c2) blocked = true;
            }
            // check intermediate cells along the line for solid walls
            const steps = Math.max(Math.abs(dx), Math.abs(dz));
            for (let s = 1; s < steps && !blocked; s++) {
                const mx = here.x + Math.round(dx * s / steps);
                const mz = here.z + Math.round(dz * s / steps);
                if (solid(new Vec3(mx, checkY, mz)) || solid(new Vec3(mx, checkY + 1, mz))) blocked = true;
            }
            // up is slow in lava, so a block higher counts as two further; prefer unobstructed cardinal ledges
            const cardinalBonus = (dx === 0 || dz === 0) ? -0.4 : 0;
            const cost = Math.hypot(dx, dz) + Math.max(0, dy) * 2 + Math.max(0, -dy) * 0.5 + (blocked ? 6 : 0) + cardinalBonus;
            if (cost < best_cost) { best_cost = cost; best = spot; }
        }
        return best;
    };
    bot.pathfinder.setGoal(null);
    const began = Date.now();
    const tried = new Set();
    try {
        let spot = landing(tried);
        let checkPos = bot.entity.position.clone();
        let checkTime = began;
        while (inLava() && Date.now() - began < max_ms && !bot.interrupt_code) {
            bot.setControlState('jump', true);
            if (spot) {
                await bot.lookAt(spot.offset(0.5, 0.5, 0.5), true);
                bot.setControlState('forward', true);
                bot.setControlState('sprint', true);
            }
            await new Promise(resolve => setTimeout(resolve, 100));
            const now = Date.now();
            if (now - checkTime >= 600) {
                if (spot && bot.entity.position.xzDistanceTo(checkPos) < 0.25) {
                    tried.add(spot.toString());
                    spot = landing(tried) ?? spot;
                } else {
                    spot = landing(tried) ?? spot;
                }
                checkPos = bot.entity.position.clone();
                checkTime = now;
            }
        }
        // a step more onto the ground, so the feet are not at the lava's edge
        if (spot && !inLava()) await new Promise(resolve => setTimeout(resolve, 300));
    } finally {
        for (const c of ['forward', 'sprint', 'jump']) bot.setControlState(c, false);
    }
    return !inLava();
}


export async function moveAway(bot, distance, flee=false) {
    assertActionOwner(bot);
    /**
     * Move away from current position in any direction.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} distance, the distance to move away.
     * @param {boolean} flee, whether to get the distance away from enemies instead, when any are nearer than that.
     * Defaults to false.
     * @returns {Promise<boolean>} true if the bot moved away, false otherwise.
     * @example
     * await skills.moveAway(bot, 8);
     **/
    const pos = bot.entity.position;
    // Fleeing is done by avoidEnemies, with an eye on where the enemies all are, and given up after twelve seconds
    // when there is nowhere to run.
    if (flee && world.getNearestEntityWhere(bot, entity => mc.isHostile(entity), distance)) {
        return await avoidEnemies(bot, distance, 12);
    }
    let goal = new pf.goals.GoalNear(pos.x, pos.y, pos.z, distance);
    let inverted_goal = new pf.goals.GoalInvert(goal);
    bot.pathfinder.setMovements(new pf.Movements(bot));

    if (modeIsOn(bot, 'cheat')) {
        const move = new pf.Movements(bot);
        const path = await bot.pathfinder.getPathTo(move, inverted_goal, 10000);
        let last_move = path.path[path.path.length-1];
        if (last_move) {
            let x = Math.floor(last_move.x);
            let y = Math.floor(last_move.y);
            let z = Math.floor(last_move.z);
            bot.chat('/tp @s ' + x + ' ' + y + ' ' + z);
            return true;
        }
    }

    const from = pos.clone();
    try {
        await goToGoal(bot, inverted_goal);
    } catch (err) {
        // (y2d) a closed room or an island has no place that far: said in a line, not thrown
        if (err.name !== 'NoPath' && err.name !== 'Timeout') throw err;
        log(bot, `Could not move ${distance} blocks away: there is no way that far from here. You are ${bot.entity.position.distanceTo(from).toFixed(1)} blocks from where you were.`);
        return false;
    }
    let new_pos = bot.entity.position;
    log(bot, `Moved away from ${from.floored()} to ${new_pos.floored()}.`);
    return true;
}

export async function moveAwayFromEntity(bot, entity, distance=16, others=[]) {
    assertActionOwner(bot);
    /**
     * Move away from the given entity.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {Entity} entity, the entity to move away from.
     * @param {number} distance, the distance to move away.
     * @param {Entity[]} others, more entities to end up that far from as well. None by default.
     * @returns {Promise<boolean>} true if the bot moved away, false otherwise.
     **/
    // Measured from where the entity is to the middle of a cell, not from the cell the entity's feet are in:
    // on a dirt path, farmland or a slab the feet are in the block's own cell and the search starts one above
    // it, so an inverted GoalFollow counted the bot as already away, and it never moved.
    const goal = new pf.goals.Goal();
    const from = [entity, ...others].map(one => one.position.clone());
    const apart = (node) => Math.min(...from.map(position => Math.hypot(node.x + 0.5 - position.x, node.z + 0.5 - position.z)));
    goal.isEnd = (node) => apart(node) > distance || Math.abs(node.y - entity.position.y) > distance + 1;
    goal.heuristic = (node) => Math.max(0, distance - apart(node));
    goal.hasChanged = () => false;
    bot.pathfinder.setMovements(new pf.Movements(bot));
    await bot.pathfinder.goto(goal);
    return true;
}

const activeFlees = new WeakMap();

// Used by self-preservation to keep an active retreat from being replaced by another low-health retreat.
export function isFleeing(bot) {
    return activeFlees.has(bot);
}

const SHELTER_BLOCKS = /^(dirt|coarse_dirt|cobblestone|stone|cobbled_deepslate|deepslate|netherrack|andesite|diorite|granite|tuff|sandstone|end_stone|.*_planks)$/;

/**
 * Blocks to wall in with, softest first. A bot with a weapon will want out again to fight on, and by hand a
 * cobblestone wall takes ten seconds a block to get through, so it only uses what breaks quickly.
 */
function shelterItems(bot) {
    const hardness = (i) => bot.registry.blocksByName[i.name]?.hardness ?? 2;
    const armed = hasMeleeWeapon(bot);
    // what the bot was sent to collect (C's reserve) is used last: a life is worth ten blocks, but not when others will do
    const kept = (i) => bot.reserved_blocks?.get(i.name) > Date.now() ? 1 : 0;
    return bot.inventory.items().filter(i => SHELTER_BLOCKS.test(i.name) && (!armed || hardness(i) <= 0.6)).sort((a, b) => kept(a) - kept(b) || hardness(a) - hardness(b));
}

function solidAt(bot, pos) {
    const b = queryBlock(bot, pos);
    return !!b && b.boundingBox === 'block';
}

const SIDES = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];

function botCell(bot) {
    const pos = bot.entity.position;
    return new Vec3(Math.floor(pos.x), Math.floor(pos.y + 0.01), Math.floor(pos.z));
}

/** True when the bot stands in a cell one block wide with solid blocks on every side of it and over its head. */
export function isSheltered(bot) {
    const cell = botCell(bot);
    if (!solidAt(bot, cell.offset(0, 2, 0)) || !solidAt(bot, cell.offset(0, -1, 0))) return false;
    for (const side of SIDES) for (const dy of [0, 1]) if (!solidAt(bot, cell.plus(side).offset(0, dy, 0))) return false;
    return true;
}

/** What walling in the bot at a cell would take: the cells to fill, lower ones first, the sides enemies are on first. */
function shelterPlan(bot, cell, hostiles) {
    const threat = (side) => {
        let worst = 0;
        for (const e of hostiles) {
            const d = e.position.minus(bot.entity.position);
            const len = Math.hypot(d.x, d.z) || 1;
            const weight = (RANGED_MOBS.includes(e.name) ? 3 : 1) / Math.max(2, len);
            worst = Math.max(worst, (d.x * side.x + d.z * side.z) / len * weight);
        }
        return worst;
    };
    const sides = [...SIDES].sort((a, b) => threat(b) - threat(a));
    const cells = [];
    for (const side of sides) for (const dy of [0, 1]) {
        const p = cell.plus(side).offset(0, dy, 0);
        if (!solidAt(bot, p)) cells.push(p);
    }
    const top = cell.offset(0, 2, 0);
    if (!solidAt(bot, top)) {
        // the roof needs something beside it to be put against
        if (!SIDES.some(side => solidAt(bot, top.plus(side)))) cells.push(top.plus(sides[sides.length - 1]));
        cells.push(top);
    }
    return cells;
}

/** True when the bot stands on 2-deep soft ground it can dig down into and cap over its head with zero starting blocks. */
function canDigBunker(bot) {
    const cell = botCell(bot);
    const feet = queryBlock(bot, cell), head = queryBlock(bot, cell.offset(0, 1, 0));
    if (!feet || !head || /water|lava|fire/.test(feet.name) || /water|lava/.test(head.name)) return false;
    const d1 = cell.offset(0, -1, 0), d2 = cell.offset(0, -2, 0), d3 = cell.offset(0, -3, 0);
    const b1 = queryBlock(bot, d1), b2 = queryBlock(bot, d2);
    if (!b1 || !b2 || b1.boundingBox !== 'block' || b2.boundingBox !== 'block') return false;
    if (!b1.diggable || !b2.diggable || bot.digTime(b1) >= 1000 || bot.digTime(b2) >= 1000) return false;
    // avoid falling blocks (sand/gravel) that would suffocate when capped or collapse walls
    if (/sand|gravel|concrete_powder/.test(b1.name) || /sand|gravel|concrete_powder/.test(b2.name)) return false;
    if (!solidAt(bot, d3)) return false;
    for (const side of SIDES) {
        if (!solidAt(bot, d1.plus(side)) || !solidAt(bot, d2.plus(side))) return false;
        if (/water|lava/.test(queryBlock(bot, cell.plus(side))?.name ?? '')) return false;
    }
    return true;
}

/**
 * Walls the bot in where it stands, with blocks from its inventory: a cell one wide and two high, closed on every
 * side and on top. Where the ground is soft it first digs one block down (saving four blocks), or two blocks down
 * when unarmed with no blocks on 2-deep soft ground (using the dug dirt to cap overhead).
 * @returns {Promise<boolean>} true when the bot is closed in.
 */
export async function digIn(bot) {
    if (isSheltered(bot)) return true;
    const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    const count = () => shelterItems(bot).reduce((sum, i) => sum + i.count, 0);
    const hostiles = hostilesNear(bot, 32);
    bot.pathfinder.setGoal(null);
    for (const c of ['forward', 'back', 'left', 'right', 'jump', 'sprint']) bot.setControlState(c, false);
    for (let i = 0; i < 10 && !bot.entity.onGround; i++) await sleep(50);
    let cell = botCell(bot);
    const feet = queryBlock(bot, cell), head = queryBlock(bot, cell.offset(0, 1, 0));
    if (!feet || !head || /water|lava|fire/.test(feet.name) || /water|lava/.test(head.name)) return false;
    // one block down, when that is quick and opens nothing (skipped at critical HP under arrow fire if we have enough blocks to wall immediately)
    const under = queryBlock(bot, cell.offset(0, -1, 0));
    const down = cell.offset(0, -1, 0);
    const need_no_pit = shelterPlan(bot, cell, hostiles).length;
    const skip_pit = bot.health <= 7 && archersInSight(bot, 22).length > 0 && count() >= need_no_pit;
    let pit = !skip_pit && !!under && under.boundingBox === 'block' && under.diggable && bot.digTime(under) < 1500
        && solidAt(bot, down.offset(0, -1, 0)) && SIDES.every(side => solidAt(bot, down.plus(side)))
        && !SIDES.some(side => /water|lava/.test(queryBlock(bot, cell.plus(side))?.name ?? ''));
    const need = shelterPlan(bot, pit ? down : cell, hostiles).length;
    const self_bunker = count() < need && !hasMeleeWeapon(bot) && !hasBow(bot) && canDigBunker(bot);
    if (count() < need && !self_bunker) return false;
    // stand in the middle of the cell, so that the bot is in the way of no block
    bot.setControlState('sneak', true);
    try {
        for (let i = 0; i < 30 && !bot.interrupt_code; i++) {
            const p = bot.entity.position;
            if (Math.hypot(cell.x + 0.5 - p.x, cell.z + 0.5 - p.z) < 0.12) break;
            await bot.lookAt(new Vec3(cell.x + 0.5, p.y + 1.62, cell.z + 0.5), true);
            bot.setControlState('forward', true);
            await sleep(50);
        }
    } finally {
        bot.setControlState('forward', false);
        bot.setControlState('sneak', false);
    }
    if (bot.interrupt_code) return false;
    if (self_bunker) {
        const d1 = cell.offset(0, -1, 0), d2 = cell.offset(0, -2, 0);
        try {
            await bot.dig(bot.blockAt(d1), true);
            for (let i = 0; i < 20 && bot.entity.position.y > d1.y + 0.1; i++) await sleep(50);
            if (bot.entity.position.y <= d1.y + 0.1 && !bot.interrupt_code) {
                await bot.dig(bot.blockAt(d2), true);
                for (let i = 0; i < 20 && bot.entity.position.y > d2.y + 0.1; i++) await sleep(50);
                if (bot.entity.position.y <= d2.y + 0.1) cell = d2;
            }
        } catch (err) { /* fall through */ }
        // brief wait to pick up the dug dirt item at our feet
        for (let i = 0; i < 8 && !shelterItems(bot).length && !bot.interrupt_code; i++) await sleep(80);
    }
    else if (pit) {
        try { await bot.dig(bot.blockAt(down), true); } catch (err) { pit = false; }
        if (pit) {
            for (let i = 0; i < 20 && bot.entity.position.y > down.y + 0.1; i++) await sleep(50);
            if (bot.entity.position.y <= down.y + 0.1) cell = down;
        }
    }
    for (let pass = 0; pass < 3 && !bot.interrupt_code; pass++) {
        const cells = shelterPlan(bot, cell, hostiles);
        if (!cells.length) break;
        for (const p of cells) {
            if (bot.interrupt_code) return false;
            // abort if a creeper lights its fuse right outside our half-built shelter
            const lit_creeper = world.getNearestEntityWhere(bot, e => e.name === 'creeper' && (e.metadata?.[16] ?? -1) > 0, 5.5);
            if (lit_creeper) return false;
            if (solidAt(bot, p)) continue;
            const item = shelterItems(bot)[0];
            if (!item) return false;
            // whatever stands where the block goes is knocked out of the way first
            const near = world.getNearestEntityWhere(bot, e => mc.isHostile(e) && e.name !== 'creeper', 3);
            if (near && pass > 0) { try { bot.attack(near); } catch (err) {/* gone */} await sleep(150); }
            await plugHole(bot, p, item);
        }
    }
    return isSheltered(bot);
}

/** Closed in, the bot eats until it is whole again, for up to a number of seconds. */
async function healInShelter(bot, seconds = 25, health = 17) {
    const start = Date.now();
    while (!bot.interrupt_code && bot.health < health && Date.now() - start < seconds * 1000 && isSheltered(bot)) {
        if (bot.food < 20 && foodItem(bot)) await eatNow(bot);
        else if (bot.food < 18) break; // nothing to eat, and no health comes back on this stomach
        else await new Promise(resolve => setTimeout(resolve, 400));
    }
}

/** True when archers have the bot in sight from more sides than a shield covers. */
function inCrossfire(bot) {
    const archers = archersInSight(bot, 32);
    if (archers.length < 3) return false;
    return !shieldInOffhand(bot) || shieldFacing(bot, archers).spread > 1.2;
}

/**
 * Creeper-safe window fight (from m5b, adapted for mob_griefing: true). Walls in when surrounded by archers on
 * multiple sides with walkers approaching, opens a 1-block window to fight through, shuts the window immediately
 * when a creeper lights its fuse (cancelling the fuse and preserving the shelter) or when low on health to heal.
 */
async function doorFight(bot) {
    const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    if (!(await digIn(bot))) return 'left';
    pauseMode(bot, 'unstuck');
    const cell = bot.entity.position.offset(0, 0.01, 0).floored();
    const near = (filter, range) => world.getNearbyEntities(bot, Infinity)
        .filter(e => mc.isHostile(e) && e.isValid !== false && filter(e) && e.position.distanceTo(bot.entity.position) <= range)
        .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
    const along = (side, e) => {
        const d = e.position.minus(bot.entity.position);
        return (d.x * side.x + d.z * side.z) / (Math.hypot(d.x, d.z) || 1);
    };
    let door = null, shield_up = false, last_swing = 0;
    const lower = () => { if (shield_up) { bot.deactivateItem(); shield_up = false; } bot.shielding_creeper = false; };
    const holds = () => solidAt(bot, cell.offset(0, 2, 0)) && SIDES.every(side => solidAt(bot, cell.plus(side)) && (side === door || solidAt(bot, cell.plus(side).offset(0, 1, 0))));
    const shut = async () => {
        lower();
        if (!door) return true;
        for (const dy of [0, 1]) {
            const p = cell.plus(door).offset(0, dy, 0);
            const item = shelterItems(bot)[0];
            if (!solidAt(bot, p) && item) await plugHole(bot, p, item);
        }
        if ([0, 1].every(dy => solidAt(bot, cell.plus(door).offset(0, dy, 0)))) door = null;
        return !door;
    };
    const open = async (side) => {
        for (const dy of [1]) {
            const block = queryBlock(bot, cell.plus(side).offset(0, dy, 0));
            if (block && block.boundingBox === 'block') { try { await bot.dig(block, true); } catch (err) {/* next time round */} }
        }
        door = side;
    };
    const start = Date.now();
    let quiet_since = Date.now(), last_kill = Date.now(), prev_count = near(() => true, 40).length;
    let shut_failed = 0, in_line = 0, turned = 0, turn = 0;
    try {
        while (Date.now() - start < 150000) {
            if (bot.interrupt_code) return 'interrupted';
            if (!holds() || bot.entity.position.distanceTo(new Vec3(cell.x + 0.5, cell.y, cell.z + 0.5)) > 0.9) return 'left';
            const now = Date.now();
            const everyone = near(() => true, 40);
            if (!everyone.length) return 'done';
            if (everyone.length < prev_count) {
                prev_count = everyone.length;
                last_kill = now;
                quiet_since = now;
            }
            if (now - last_kill > 35000) {
                if (bot.health < 17 && bot.food < 20 && foodItem(bot) && (await shut())) await healInShelter(bot, 12, 18);
                return 'done';
            }

            // hurt: shut the window and eat
            if (bot.health < 11 && foodItem(bot) && now - shut_failed > 1500) {
                if (await shut()) {
                    await healInShelter(bot);
                    await weaponInHand(bot);
                    continue;
                }
                shut_failed = now;
                await weaponInHand(bot);
            }

            const me = bot.entity.position;
            const level = (e) => Math.abs(e.position.y - me.y) < 3;
            const close = everyone.filter(e => level(e) && e.position.distanceTo(me) <= 5);
            if (close.length) {
                quiet_since = now;
                // prioritize creeper at the walls so we control its line-of-sight and never let it blow up the shelter
                const creeper_any = close.find(e => e.name === 'creeper');
                const focus = creeper_any ?? close[0];
                const want = [...SIDES].sort((a, b) => along(b, focus) - along(a, focus))[0];
                if (!door) { await open(want); await weaponInHand(bot); in_line = now; continue; }
                const arrow = shieldInOffhand(bot) ? nextArrow(bot) : null;
                const creeper_vis = creeper_any && clearShot(bot, aimPoint(creeper_any));
                const creeper_lit = creeper_any && (creeper_any.metadata?.[16] ?? -1) > 0;
                const target = close.find(e => Math.hypot(e.position.x - me.x, e.position.z - me.z) <= 3.3 && Math.abs(e.position.y - me.y) < 2 && clearShot(bot, aimPoint(e)));
                if (target || creeper_vis) in_line = now;
                if (creeper_lit) {
                    // shut the window immediately to break line of sight and defuse the creeper before it destroys the shelter
                    const closed = await shut();
                    if (closed) {
                        await sleep(900); // let the fuse reset behind the closed wall
                        continue;
                    }
                    // could not close: raise shield facing the creeper to absorb the blast
                    if (shieldInOffhand(bot)) {
                        bot.shielding_creeper = true;
                        await bot.lookAt(creeper_any.position.offset(0, 1.3, 0), true);
                        if (!shield_up) { bot.activateItem(true); shield_up = true; }
                    }
                }
                else if (creeper_vis && Math.hypot(creeper_any.position.x - me.x, creeper_any.position.z - me.z) <= 3.3) {
                    // strike the unlit creeper to knock it back, then immediately shut if it stays close
                    lower();
                    await bot.lookAt(creeper_any.position.offset(0, 1.3, 0), true);
                    if (now - last_swing >= swingCooldown(bot)) {
                        await weaponInHand(bot);
                        try { bot.attack(creeper_any); } catch (err) {/* gone */}
                        last_swing = bot._last_swing = Date.now();
                    }
                }
                else if (arrow && arrow.due <= 700 && clearShot(bot, headPoint(arrow.archer), true)) {
                    await bot.lookAt(headPoint(arrow.archer), true);
                    if (!shield_up) { bot.activateItem(true); shield_up = true; }
                }
                else if (target) {
                    lower();
                    await bot.lookAt(target.position.offset(0, (target.height ?? 1.8) * 0.8, 0), true);
                    if (now - last_swing >= swingCooldown(bot)) {
                        await weaponInHand(bot);
                        try { bot.attack(target); } catch (err) {/* it is gone */}
                        last_swing = bot._last_swing = Date.now();
                    }
                }
                else {
                    lower();
                    if (now - in_line > 1500 && door !== want) {
                        if (await shut()) { await open(want); await weaponInHand(bot); }
                        in_line = Date.now();
                    }
                }
                await sleep(50);
                continue;
            }

            // nobody at the walls. archers further off are shot through the window, from behind the shield
            lower();
            const shooting = everyone.filter(e => ARCHERS.includes(e.name) && level(e));
            if (hasBow(bot) && door && archersInSight(bot, 40).length) {
                const before = everyone.length;
                const outcome = await archerDuel(bot);
                if (outcome === 'interrupted') return 'interrupted';
                const after = near(() => true, 40).length;
                if (after < before) { prev_count = after; last_kill = quiet_since = Date.now(); turned = 0; continue; }
                if (outcome === 'done' || outcome === 'reposition') turned = 0; // rotate window without resetting quiet timer
                else { await sleep(200); continue; }
            }
            const expected = everyone.some(e => level(e) && e.position.distanceTo(me) <= 32);
            if (now - quiet_since > (expected ? 12000 : 3500)) {
                // heal up behind closed walls before stepping out into the open
                if (bot.health < 17 && bot.food < 20 && foodItem(bot) && (await shut())) {
                    await healInShelter(bot, 15, 18);
                }
                return 'done';
            }
            if (hasBow(bot) && shooting.length && now - turned > 2500) {
                const archer = shooting[turn++ % shooting.length];
                const side = [...SIDES].sort((a, b) => along(b, archer) - along(a, archer))[0];
                if (door !== side && (await shut())) await open(side);
                turned = Date.now();
                continue;
            }
            if (bot.health < 17 && bot.food < 20 && foodItem(bot) && !door) await eatNow(bot); else await sleep(200);
        }
        return 'done';
    } finally {
        lower();
    }
}

/** Hostile mobs the bot knows of within a distance. */
function hostilesNear(bot, distance) {
    const me = bot.entity.position;
    return world.getNearbyEntities(bot, Infinity).filter(e => mc.isHostile(e) && e.position.distanceTo(me) < distance);
}

/**
 * How good a spot is to flee to: far from every enemy when there, not past an enemy on the way, not next to lava
 * or fire, and not further than it has to be. Higher is better.
 */
function fleeScore(bot, spot, hostiles) {
    const me = bot.entity.position;
    let at_spot = 24, on_way = 8;
    const travel = spot.distanceTo(me);
    const steps = Math.max(1, Math.ceil(travel / 2));
    for (const e of hostiles) {
        // an archer hits from far off, so it counts as nearer than it is,
        const reach = RANGED_MOBS.includes(e.name) || e.name === 'creeper' ? 0.6 : 1; // and a creeper's blast reaches further than a fist
        // but an archer with no line to the spot can do nothing to whoever stands there, even behind a nearby wall
        const hidden = RANGED_MOBS.includes(e.name) && e.position.distanceTo(spot) > 1.8 && !archerSees(bot, e, spot);
        at_spot = Math.min(at_spot, hidden ? Math.max(e.position.distanceTo(spot), 12) : e.position.distanceTo(spot) * reach);
        for (let i = 1; i <= steps; i++) {
            const p = me.plus(spot.minus(me).scaled(i / steps));
            on_way = Math.min(on_way, e.position.distanceTo(p));
        }
    }
    let score = at_spot + on_way * 0.75 - travel * 0.1;
    for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
        for (const dy of [-1, 0]) {
            const b = queryBlock(bot, spot.offset(dx, dy, dz));
            if (b && /lava|fire|magma|cactus/.test(b.name)) { score -= 1.5; break; }
        }
    }
    return score;
}

/** The best place to flee to among spots around the bot, or null when where it stands is as good as any. */
function fleeSpot(bot, hostiles, keep, avoid) {
    const me = bot.entity.position;
    let best = null, best_score = fleeScore(bot, me, hostiles) + 1.5;
    if (!safeToStand(bot, me.offset(0, 0.01, 0))) best_score = -Infinity; // in lava, fire or water: anywhere else
    const has_archer = hostiles.some(e => RANGED_MOBS.includes(e.name));
    const radii = has_archer ? [3, 5, 9, 14] : [5, 9, 14];
    for (let a = 0; a < 16; a++) {
        const angle = a * Math.PI / 8;
        for (const r of radii) {
            const x = Math.floor(me.x + Math.cos(angle) * r) + 0.5, z = Math.floor(me.z + Math.sin(angle) * r) + 0.5;
            for (const dy of [0, 1, -1, 2, -2, 3, -3]) {
                const spot = new Vec3(x, Math.floor(me.y) + dy, z);
                if (!safeToStand(bot, spot)) continue;
                if (avoid.some(bad => bad.distanceTo(spot) < 2)) break;
                let score = fleeScore(bot, spot, hostiles);
                if (keep && keep.distanceTo(spot) < 2.5) score += 2.5; // stay with a choice unless another is clearly better
                if (score > best_score) { best_score = score; best = spot; }
                break;
            }
        }
    }
    return best;
}

/**
 * (after m5c) True when running is not enough and walling in is worth the two or three seconds it takes standing
 * still: the blocks are there (or 2-deep soft ground when unarmed), nothing that walks is near enough to stop it,
 * no creeper is near enough to come and blow the half built cell up, and either the bot has nothing to fight with
 * and an archer has a line to it or enemies are all about, or it is armed and badly hurt, or two archers are on it.
 */
function shouldDigIn(bot, hostiles) {
    const armed = hasMeleeWeapon(bot);
    const has_blocks = shelterItems(bot).reduce((sum, i) => sum + i.count, 0) >= 2;
    const can_bunker = !has_blocks && !armed && !hasBow(bot) && canDigBunker(bot);
    if (!has_blocks && !can_bunker) return false;
    if (shieldInOffhand(bot) && bot.health > 10) return false;
    const me = bot.entity.position;
    if (hostiles.some(e => !RANGED_MOBS.includes(e.name) && e.position.distanceTo(me) < (e.name === 'creeper' ? 12 : 9))) return false;
    const archers = hostiles.filter(e => RANGED_MOBS.includes(e.name) && e.position.distanceTo(me) < 24);
    const seen = archers.some(e => archerSees(bot, e, me));
    // at critical HP under open arrow fire, only dig in if we can put up walls immediately without digging a pit first
    if (bot.health <= 6 && seen && !can_bunker && shelterItems(bot).reduce((sum, i) => sum + i.count, 0) < 9) return false;
    if (armed && bot.health <= 10 && hostiles.some(e => e.position.distanceTo(me) < 16)) return true;
    if (!armed && !hasBow(bot)) return seen || hostiles.filter(e => e.position.distanceTo(me) < 20).length >= 3;
    return archers.length >= 2 && seen;
}


export async function avoidEnemies(bot, distance=16, max_seconds=-1) {
    assertActionOwner(bot);
    /**
     * Move a given distance away from all nearby enemy mobs.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} distance, the distance to move away.
     * @param {number} max_seconds, give up after this many seconds, for when there is nowhere to run. Defaults to -1 for no limit.
     * @returns {Promise<boolean>} true if the bot moved away, false otherwise.
     * @example
     * await skills.avoidEnemies(bot, 8);
     **/
    const flee = {};
    const clearFlee = () => {
        if (activeFlees.get(bot) === flee) activeFlees.delete(bot);
    };
    activeFlees.set(bot, flee);
    const unregister = onActionCleanup(bot, clearFlee);
    const start = Date.now();
    try {
        let enemy = world.getNearestEntityWhere(bot, entity => mc.isHostile(entity), distance);
        while (enemy && !bot.interrupt_code) {
            if (max_seconds > 0 && Date.now() - start > max_seconds * 1000) {
                bot.pathfinder.stop?.();
                log(bot, `Could not get ${distance} away from the ${enemy.name} in ${max_seconds} seconds.`);
                return false;
            }
            const follow = new pf.goals.GoalFollow(enemy, distance + 1);
            bot.pathfinder.setMovements(new pf.Movements(bot));
            bot.pathfinder.setGoal(new pf.goals.GoalInvert(follow), true);
            await new Promise(resolve => setTimeout(resolve, 500));
            if (bot.interrupt_code) break;
            enemy = world.getNearestEntityWhere(bot, entity => mc.isHostile(entity), distance);
            if (enemy && enemy.name !== 'creeper' && bot.entity.position.distanceTo(enemy.position) < 3) {
                await attackEntity(bot, enemy, false);
            }
        }
    } finally {
        unregister();
        if (activeFlees.get(bot) === flee) {
            clearFlee();
            bot.pathfinder.stop?.();
        }
    }
    log(bot, `Moved ${distance} away from enemies.`);
    return true;
}

export async function stay(bot, seconds=30, strict=false) {
    assertActionOwner(bot);
    /**
     * Stay in the current position until interrupted. The bot does not wander, but it still saves itself, defends
     * itself and flees, any of which ends the stay, and it picks up items dropped near it and comes back to its
     * place. With strict, every mode is paused and nothing moves it.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} seconds, the number of seconds to stay. Defaults to 30. -1 for indefinite.
     * @param {boolean} strict, whether to pause every mode: no defending, no fleeing, no picking up. Defaults to false.
     * @returns {Promise<boolean>} true if the bot stayed, false otherwise.
     * @example
     * await skills.stay(bot);
     * await skills.stay(bot, 60, true);
     **/
    const paused = ['unstuck', 'hunting', 'torch_placing', 'item_collecting', 'elbow_room'];
    if (strict) paused.push('self_preservation', 'cowardice', 'self_defense', 'aggression');
    for (const mode of paused) pauseMode(bot, mode);
    const picks_up = !strict && modeIsOn(bot, 'item_collecting');
    const home = bot.entity.position.clone();
    // what is picked up, by the item-collecting mode's own rule
    const collecting = { prev_item: null, noticed_at: -1 };
    let picked_up = false;
    let start = Date.now();
    let floating = false;
    while (!bot.interrupt_code && (seconds === -1 || Date.now() - start < seconds*1000)) {
        if (picks_up) {
            if (await itemToCollect(bot, collecting, 1)) {
                const carried = () => bot.inventory.items().reduce((sum, stack) => sum + stack.count, 0);
                const before = carried();
                await pickupNearbyItems(bot);
                if (carried() > before) picked_up = true;
                if (!bot.interrupt_code && bot.entity.position.distanceTo(home) > 1.5)
                    await goToPosition(bot, home.x, home.y, home.z, 1);
            }
        }
        // staying under water would drown the bot, so float even though self preservation is paused
        const head_in_water = isWaterBlock(queryBlock(bot, bot.entity.position.offset(0, 1.62, 0)));
        if (head_in_water !== floating) {
            floating = head_in_water;
            bot.setControlState('jump', floating);
        }
        await new Promise(resolve => setTimeout(resolve, floating ? 100 : 500));
    }
    if (floating) bot.setControlState('jump', false);
    log(bot, `Stayed for ${(Date.now() - start)/1000} seconds${picked_up ? ', and picked up what was dropped nearby' : ''}.`);
    return true;
}

export async function useDoor(bot, door_pos=null) {
    assertActionOwner(bot);
    /**
     * Use the door at the given position.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {Vec3} door_pos, the position of the door to use. If null, the nearest door will be used.
     * @returns {Promise<boolean>} true if the door was used, false otherwise.
     * @example
     * let door = world.getNearestBlock(bot, "oak_door", 16).position;
     * await skills.useDoor(bot, door);
     **/
    if (!door_pos) {
        // One search for every kind of door at once, which also finds the nearest door, not the nearest of
        // the first kind listed. A search per kind scanned the area once for each of them.
        door_pos = world.getNearestBlocks(bot, mc.HAND_OPENED_DOORS, 16, 1)[0]?.position;
    } else {
        door_pos = Vec3(door_pos.x, door_pos.y, door_pos.z);
    }
    if (!door_pos) {
        log(bot, `Could not find a door to use.`);
        return false;
    }

    bot.pathfinder.setGoal(new pf.goals.GoalNear(door_pos.x, door_pos.y, door_pos.z, 1));
    await new Promise((resolve) => setTimeout(resolve, 1000));
    while (bot.pathfinder.isMoving()) {
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    
    let door_block = queryBlock(bot, door_pos);
    // Face the middle of the doorway: the walk below is straight ahead. A block's position is its corner,
    // and facing that, the bot walks into the edge of a door that is already open.
    await bot.lookAt(door_pos.offset(0.5, 0.5, 0.5));
    if (!door_block._properties.open)
        await bot.activateBlock(door_block);
    
    bot.setControlState("forward", true);
    await new Promise((resolve) => setTimeout(resolve, 600));
    bot.setControlState("forward", false);
    await bot.activateBlock(door_block);

    log(bot, `Used door at ${door_pos}.`);
    return true;
}

const latestSleeps = new WeakMap();

export async function goToBed(bot) {
    assertActionOwner(bot);
    /**
     * Sleep in the nearest bed.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @returns {Promise<boolean>} true if the bed was found, false otherwise.
     * @example
     * await skills.goToBed(bot);
     **/
    // Occupancy is recorded on the head half. Discard foot halves before limiting the search.
    const freeBed = block => {
        if (!block?.name.endsWith('_bed')) return false;
        const { part, occupied } = block.getProperties?.() ?? {};
        return part !== 'foot' && occupied !== true;
    };
    const [found] = world.getNearestBlocksWhere(bot, freeBed, 32, 1);
    if (!found) {
        log(bot, `Could not find a bed to sleep in.`);
        return false;
    }
    const loc = found.position;
    if (!await goToPosition(bot, loc.x, loc.y, loc.z)) {
        log(bot, `Could not reach the bed.`);
        return false;
    }
    assertActionOwner(bot);
    const bed = queryBlock(bot, loc);
    if (!freeBed(bed)) {
        log(bot, `The bed is no longer available.`);
        return false;
    }
    // The night can last until morning on a server where not enough players sleep. When the action is
    // stopped, the bot gets out of bed at once, so the next action doesn't start with it lying down. A stop
    // can come before the server says the bot is asleep, and that answer can arrive once a newer action has
    // begun: the bot then gets up only if no newer sleep has lain down since, and only once.
    const sleep = {};
    const getUp = () => {
        if (latestSleeps.get(bot) !== sleep || !bot.isSleeping) return;
        latestSleeps.delete(bot);
        bot.wake().catch(err => console.warn('Getting out of bed:', err.message));
    };
    latestSleeps.set(bot, sleep);
    const unregister = onActionCleanup(bot, getUp);
    try {
        await bot.sleep(bed);
        if (!bot.interrupt_code) {
            log(bot, `You are in bed.`);
            pauseMode(bot, 'unstuck');
        }
        while (bot.isSleeping && !bot.interrupt_code) {
            await new Promise(resolve => setTimeout(resolve, 500));
        }
        if (bot.interrupt_code) {
            getUp();
            log(bot, `You got out of bed: the sleep was stopped.`);
            return false;
        }
    } finally { unregister(); }
    log(bot, `You have woken up.`);
    return true;
}

export async function tillAndSow(bot, x, y, z, seedType=null) {
    assertActionOwner(bot);
    /**
     * Till the ground at the given position and plant the given seed type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {number} x, the x coordinate to till.
     * @param {number} y, the y coordinate to till.
     * @param {number} z, the z coordinate to till.
     * @param {string} plantType, the type of plant to plant. Defaults to none, which will only till the ground.
     * @returns {Promise<boolean>} true if the ground was tilled, false otherwise.
     * @example
     * let position = world.getPosition(bot);
     * await skills.tillAndSow(bot, position.x, position.y - 1, position.x, "wheat");
     **/
    let pos = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
    let block = bot.blockAt(pos);
    log(bot, `Planting ${seedType} at x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)}.`);

    if (modeIsOn(bot, 'cheat')) {
        let to_remove = ['_seed', '_seeds'];
        for (let remove of to_remove) {
            if (seedType?.endsWith(remove)) {
                seedType = seedType.replace(remove, '');
            }
        }
        if (!await placeBlock(bot, 'farmland', x, y, z)) return false;
        return seedType ? await placeBlock(bot, seedType, x, y+1, z) : true;
    }

    if (block.name !== 'grass_block' && block.name !== 'dirt' && block.name !== 'farmland') {
        log(bot, `Cannot till ${block.name}, must be grass_block or dirt.`);
        return false;
    }
    let above = bot.blockAt(new Vec3(x, y+1, z));
    if (above.name !== 'air') {
        if (block.name === 'farmland') {
            log(bot, `Land is already farmed with ${above.name}.`);
            return true;
        }
        let broken = await breakBlockAt(bot, x, y+1, z);
        if (!broken) {
            log(bot, `Cannot cannot break above block to till.`);
            return false;
        }
    }
    // if distance is too far, move to the block
    if (bot.entity.position.distanceTo(block.position) > 4.5) {
        let pos = block.position;
        bot.pathfinder.setMovements(new pf.Movements(bot));
        await goToGoal(bot, new pf.goals.GoalNear(pos.x, pos.y, pos.z, 4));
    }
    if (block.name !== 'farmland') {
        let hoe = bot.inventory.items().find(item => item.name.includes('hoe'));
        let to_equip = hoe?.name || 'diamond_hoe';
        if (!await equip(bot, to_equip)) {
            log(bot, `Cannot till, no hoes.`);
            return false;
        }
        await bot.activateBlock(block);
        // The server turns the ground a moment after the click, and a seed sown before then falls on grass.
        if (!await blockBecomes(bot, pos, b => b?.name === 'farmland')) {
            log(bot, `Could not till the block at x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)}: it did not turn to farmland.`);
            return false;
        }
        block = bot.blockAt(pos);
        log(bot, `Tilled block x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)}.`);
    }
    
    if (seedType) {
        if (seedType.endsWith('seed') && !seedType.endsWith('seeds'))
            seedType += 's'; // fixes common mistake
        let equipped_seeds = await equip(bot, seedType);
        if (!equipped_seeds) {
            log(bot, `No ${seedType} to plant.`);
            return false;
        }

        await bot.activateBlock(block);
        if (!await blockBecomes(bot, pos.offset(0, 1, 0), b => b && b.name !== 'air')) {
            log(bot, `Could not plant ${seedType} at x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)}: nothing grew there.`);
            return false;
        }
        log(bot, `Planted ${seedType} at x:${x.toFixed(1)}, y:${y.toFixed(1)}, z:${z.toFixed(1)}.`);
    }
    return true;
}

// Waits up to `ms` for the block at `pos` to pass `isDone`, as the server answers a click a moment after it.
async function blockBecomes(bot, pos, isDone, ms = 1500) {
    const end = Date.now() + ms;
    while (!isDone(bot.blockAt(pos))) {
        if (Date.now() > end) return false;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    return true;
}

export async function activateNearestBlock(bot, type) {
    assertActionOwner(bot);
    /**
     * Activate the nearest block of the given type.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {string} type, the type of block to activate.
     * @returns {Promise<boolean>} true if the block was activated, false otherwise.
     * @example
     * await skills.activateNearestBlock(bot, "lever");
     * **/
    let block = world.getNearestBlock(bot, type, 16);
    if (!block) {
        log(bot, `Could not find any ${type} to activate.`);
        return false;
    }
    if (bot.entity.position.distanceTo(block.position) > 4.5) {
        let pos = block.position;
        bot.pathfinder.setMovements(new pf.Movements(bot));
        await goToGoal(bot, new pf.goals.GoalNear(pos.x, pos.y, pos.z, 4));
    }
    await bot.activateBlock(block);
    log(bot, `Activated ${type} at x:${block.position.x.toFixed(1)}, y:${block.position.y.toFixed(1)}, z:${block.position.z.toFixed(1)}.`);
    return true;
}

/**
 * Helper function to find and navigate to a villager for trading
 * @param {MinecraftBot} bot - reference to the minecraft bot
 * @param {number} id - the entity id of the villager
 * @returns {Promise<Object|null>} the villager entity if found and reachable, null otherwise
 */
async function findAndGoToVillager(bot, id) {
    id = id+"";
    const entity = world.getNearbyEntities(bot, Infinity).find(entity => entity.id + "" === id);
    
    if (!entity) {
        log(bot, `Cannot find villager with id ${id}`);
        let entities = world.getNearbyEntities(bot, 16);
        let villager_list = "Available villagers:\n";
        for (let entity of entities) {
            if (entity.name === 'villager') {
                if (entity.metadata && entity.metadata[16] === true) {
                    villager_list += `${entity.id}: baby villager\n`;
                } else {
                    const profession = world.getVillagerProfession(entity);
                    villager_list += `${entity.id}: ${profession}\n`;
                }
            }
        }
        if (villager_list === "Available villagers:\n") {
            log(bot, "No villagers found nearby.");
            return null;
        }
        log(bot, villager_list);
        return null;
    }
    
    if (entity.entityType !== bot.registry.entitiesByName.villager.id) {
        log(bot, 'Entity is not a villager');
        return null;
    }
    
    if (entity.metadata && entity.metadata[16] === true) {
        log(bot, 'This is either a baby villager or a villager with no job - neither can trade');
        return null;
    }
    
    const distance = bot.entity.position.distanceTo(entity.position);
    if (distance > 4) {
        log(bot, `Villager is ${distance.toFixed(1)} blocks away, moving closer...`);
        try {
            pauseMode(bot, 'unstuck');
            const goal = new pf.goals.GoalFollow(entity, 2);
            await goToGoal(bot, goal);
            
            
            log(bot, 'Successfully reached villager');
        } catch (err) {
            log(bot, 'Failed to reach villager - pathfinding error or villager moved');
            console.log(err);
            return null;
        } finally {
            unpauseMode(bot, 'unstuck');
        }
    }
    
    return entity;
}

/**
 * Show available trades for a specified villager
 * @param {MinecraftBot} bot - reference to the minecraft bot
 * @param {number} id - the entity id of the villager to show trades for
 * @returns {Promise<boolean>} true if trades were shown successfully, false otherwise
 * @example
 * await skills.showVillagerTrades(bot, "123");
 */
export async function showVillagerTrades(bot, id) {
    assertActionOwner(bot);
    const villagerEntity = await findAndGoToVillager(bot, id);
    if (!villagerEntity) {
        return false;
    }
    
    try {
        const villager = await opening(bot, () => bot.openVillager(villagerEntity));
        
        if (!villager.trades || villager.trades.length === 0) {
            log(bot, 'This villager has no trades available - might be sleeping, a baby, or jobless');
            villager.close();
            return false;
        }
        
        log(bot, `Villager has ${villager.trades.length} available trades:`);
        stringifyTrades(bot, villager.trades).forEach((trade, i) => {
            const tradeInfo = `${i + 1}: ${trade}`;
            console.log(tradeInfo);
            log(bot, tradeInfo);
        });
        
        villager.close();
        return true;
    } catch (err) {
        log(bot, 'Failed to open villager trading interface - they might be sleeping, a baby, or jobless');
        console.log('Villager trading error:', err.message);
        return false;
    }
}

/**
 * Trade with a specified villager
 * @param {MinecraftBot} bot - reference to the minecraft bot
 * @param {number} id - the entity id of the villager to trade with
 * @param {number} index - the index (1-based) of the trade to execute
 * @param {number} count - how many times to execute the trade (optional)
 * @returns {Promise<boolean>} true if trade was successful, false otherwise
 * @example
 * await skills.tradeWithVillager(bot, "123", "1", "2");
 */
export async function tradeWithVillager(bot, id, index, count) {
    assertActionOwner(bot);
    const villagerEntity = await findAndGoToVillager(bot, id);
    if (!villagerEntity) {
        return false;
    }
    
    try {
        const villager = await opening(bot, () => bot.openVillager(villagerEntity));
        
        if (!villager.trades || villager.trades.length === 0) {
            log(bot, 'This villager has no trades available - might be sleeping, a baby, or jobless');
            villager.close();
            return false;
        }
        
        const tradeIndex = parseInt(index) - 1; // Convert to 0-based index
        const trade = villager.trades[tradeIndex];
        
        if (!trade) {
            log(bot, `Trade ${index} not found. This villager has ${villager.trades.length} trades available.`);
            villager.close();
            return false;
        }
        
        if (trade.disabled) {
            log(bot, `Trade ${index} is currently disabled`);
            villager.close();
            return false;
        }

        const item_2 = trade.inputItem2 ? stringifyItem(bot, trade.inputItem2)+' ' : '';
        log(bot, `Trading ${stringifyItem(bot, trade.inputItem1)} ${item_2}for ${stringifyItem(bot, trade.outputItem)}...`);
        
        const maxPossibleTrades = trade.maximumNbTradeUses - trade.nbTradeUses;
        const requestedCount = count;
        const actualCount = Math.min(requestedCount, maxPossibleTrades);
        
        if (actualCount <= 0) {
            log(bot, `Trade ${index} has been used to its maximum limit`);
            villager.close();
            return false;
        }
        
        if (!hasResources(villager.slots, trade, actualCount)) {
            log(bot, `Don't have enough resources to execute trade ${index} ${actualCount} time(s)`);
            villager.close();
            return false;
        }
        
        log(bot, `Executing trade ${index} ${actualCount} time(s)...`);
        
        try {
            await bot.trade(villager, tradeIndex, actualCount);
            log(bot, `Successfully traded ${actualCount} time(s)`);
            villager.close();
            return true;
        } catch (tradeErr) {
            log(bot, 'An error occurred while trying to execute the trade');
            console.log('Trade execution error:', tradeErr.message);
            villager.close();
            return false;
        }
    } catch (err) {
        log(bot, 'Failed to open villager trading interface');
        console.log('Villager interface error:', err.message);
        return false;
    }
}

function hasResources(window, trade, count) {
    const first = enough(trade.inputItem1, count);
    const second = !trade.inputItem2 || enough(trade.inputItem2, count);
    return first && second;

    function enough(item, count) {
        let c = 0;
        window.forEach((element) => {
            if (element && element.type === item.type && element.metadata === item.metadata) {
                c += element.count;
            }
        });
        return c >= item.count * count;
    }
}

function stringifyTrades(bot, trades) {
    return trades.map((trade) => {
        let text = stringifyItem(bot, trade.inputItem1);
        if (trade.inputItem2) text += ` & ${stringifyItem(bot, trade.inputItem2)}`;
        if (trade.disabled) text += ' x '; else text += ' » ';
        text += stringifyItem(bot, trade.outputItem);
        return `(${trade.nbTradeUses}/${trade.maximumNbTradeUses}) ${text}`;
    });
}

function stringifyItem(bot, item) {
    if (!item) return 'nothing';
    let text = `${item.count} ${item.displayName}`;
    if (item.nbt && item.nbt.value) {
        const ench = item.nbt.value.ench;
        const StoredEnchantments = item.nbt.value.StoredEnchantments;
        const Potion = item.nbt.value.Potion;
        const display = item.nbt.value.display;

        if (Potion) text += ` of ${Potion.value.replace(/_/g, ' ').split(':')[1] || 'unknown type'}`;
        if (display) text += ` named ${display.value.Name.value}`;
        if (ench || StoredEnchantments) {
            text += ` enchanted with ${(ench || StoredEnchantments).value.value.map((e) => {
                const lvl = e.lvl.value;
                const id = e.id.value;
                return bot.registry.enchantments[id].displayName + ' ' + lvl;
            }).join(' ')}`;
        }
    }
    return text;
}

export async function digDown(bot, distance = 10) {
    assertActionOwner(bot);
    /**
     * Digs down a specified distance. Will stop if it reaches lava, water, or a fall of >=4 blocks below the bot.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @param {int} distance, distance to dig down.
     * @returns {Promise<boolean>} true if successfully dug all the way down.
     * @example
     * await skills.digDown(bot, 10);
     **/

    let start_block_pos = bot.blockAt(bot.entity.position).position;
    const inWater = () => [0, 1].some(dy => bot.blockAt(bot.entity.position.offset(0, dy, 0))?.name === 'water');
    if (inWater()) {
        log(bot, `Cannot dig down while standing in water, the shaft would flood. Move to dry ground first.`);
        return false;
    }
    for (let i = 1; i <= distance; i++) {
        // water from above or the side follows the bot down
        if (inWater()) {
            log(bot, `Dug down ${i-1} blocks, then water flowed into the shaft. Swimming back up.`);
            await swimToSurface(bot);
            return false;
        }
        const targetBlock = bot.blockAt(start_block_pos.offset(0, -i, 0));
        let belowBlock = bot.blockAt(start_block_pos.offset(0, -i-1, 0));

        if (!targetBlock || !belowBlock) {
            log(bot, `Dug down ${i-1} blocks, but reached the end of the world.`);
            return true;
        }

        // Check for lava, water
        if (targetBlock.name === 'lava' || targetBlock.name === 'water' || 
            belowBlock.name === 'lava' || belowBlock.name === 'water') {
            log(bot, `Dug down ${i-1} blocks, but reached ${belowBlock ? belowBlock.name : '(lava/water)'}`);
            return false;
        }

        const MAX_FALL_BLOCKS = 2;
        let num_fall_blocks = 0;
        for (let j = 0; j <= MAX_FALL_BLOCKS; j++) {
            if (!belowBlock || (belowBlock.name !== 'air' && belowBlock.name !== 'cave_air')) {
                break;
            }
            num_fall_blocks++;
            belowBlock = bot.blockAt(belowBlock.position.offset(0, -1, 0));
        }
        if (num_fall_blocks > MAX_FALL_BLOCKS) {
            log(bot, `Dug down ${i-1} blocks, but reached a drop below the next block.`);
            return false;
        }

        if (targetBlock.name === 'air' || targetBlock.name === 'cave_air') {
            log(bot, 'Skipping air block');
            console.log(targetBlock.position);
            continue;
        }

        let dug = await breakBlockAt(bot, targetBlock.position.x, targetBlock.position.y, targetBlock.position.z);
        if (!dug) {
            log(bot, 'Failed to dig block at position:' + targetBlock.position);
            return false;
        }
    }
    log(bot, `Dug down ${distance} blocks.`);
    return true;
}

// The lowest the Nether's bedrock roof comes down to. Over it is the roof's top, which no way leads to.
const NETHER_ROOF_Y = 123;

/**
 * Where a bot would stand at the top of one column, from what it knows of the column (queryBlock), or null.
 * The top is the highest ground the bot knows of, when nothing is on it, or the top water block, where a bot
 * floats with its head out. A cell the bot knows nothing of is no obstacle: the ground under it may be the
 * highest the bot knows of, and from there it sees more. Leaves are passed by, and ground with something on it,
 * a trunk or a wall, rules the column out, as lava does.
 * Under a roof (the Nether's) the highest ground is the roof itself, so there it looks on down through the rock
 * for the highest ground with room the bot knows is free.
 * @param {number} top - the highest y to look from
 * @param {boolean} under_roof - the column is under a roof
 */
function columnTop(bot, x, z, top, bottom, under_roof) {
    const known = (y) => queryBlock(bot, new Vec3(x, y, z));
    const occupied = (block) => block && (block.boundingBox === 'block' || block.name === 'lava');
    const room = (y) => {
        const block = known(y);
        return under_roof ? Boolean(block) && !occupied(block) : !occupied(block);
    };
    for (let y = top; y >= bottom; y--) {
        const block = known(y);
        if (!block || block.name.includes('leaves')) continue;
        if (block.name === 'lava') return null;
        if (isWaterBlock(block) && block.boundingBox !== 'block') return room(y + 1) ? new Vec3(x, y, z) : null;
        if (block.boundingBox !== 'block') continue;
        if (room(y + 1) && room(y + 2)) return new Vec3(x, y + 1, z);
        if (!under_roof) return null;
    }
    return null;
}

export async function goToSurface(bot) {
    assertActionOwner(bot);
    /**
     * Navigate to the surface, the nearest open ground under the sky around the bot's position, or the top of the
     * water over it. Also gets the bot out of a shaft it dug. The Nether has no sky: there it goes to the open
     * ground around it, under the bedrock roof.
     * @param {MinecraftBot} bot, reference to the minecraft bot.
     * @returns {Promise<boolean>} true if the surface was reached, false otherwise.
     **/
    // The surface is read from what the bot knows of the columns around it, not just its own, so the bottom of a
    // shaft open to the sky does not count. Underground it may know only the roof over its head: it climbs to the
    // highest place it knows of, looks again from there, and goes on until the place it finds is where it is.
    const nether = /nether/.test(bot.game?.dimension ?? '');
    const bottom = bot.game?.minY ?? -64;
    // in the Nether, never the roof: only what is under it. And with no sky to climb toward, only ground with room
    // the bot knows is free
    const top = nether ? NETHER_ROOF_Y - 1 : bottom + (bot.game?.height ?? 384) - 1;
    const radius = 4;
    const surfaceNear = (pos) => {
        const spots = [];
        for (let dx = -radius; dx <= radius; dx++) {
            for (let dz = -radius; dz <= radius; dz++) {
                const spot = columnTop(bot, pos.x + dx, pos.z + dz, top, bottom, nether);
                if (spot) spots.push(spot);
            }
        }
        if (spots.length === 0) return null;
        // the ground level around here, not a tree or a tower, nor the bottom of a shaft
        const heights = spots.map(spot => spot.y).sort((a, b) => a - b);
        const surface_y = heights[Math.floor(heights.length / 2)];
        return spots
            .filter(spot => Math.abs(spot.y - surface_y) <= 2)
            .sort((a, b) => a.distanceTo(pos) - b.distanceTo(pos))[0];
    };
    let last_spot = null;
    let stalled = 0;
    for (let round = 0; round < 64 && !bot.interrupt_code; round++) {
        const pos = bot.entity.position.floored();
        const spot = surfaceNear(pos);
        if (!spot) {
            log(bot, 'Could not find the surface near here.');
            return false;
        }
        if (spot.distanceTo(pos) < 1) {
            log(bot, round === 0 ? `Already on the surface at y=${pos.y}.` : `Reached the surface at y=${pos.y}.`);
            return true;
        }
        // the same place again, or no higher for two tries: the way there is not getting anywhere
        if (last_spot?.equals(spot) || stalled >= 2) {
            log(bot, `Could not reach the surface at ${spot}.`);
            return false;
        }
        last_spot = spot;
        await goToPosition(bot, spot.x, spot.y, spot.z, 0);
        stalled = bot.entity.position.y > pos.y + 0.5 ? 0 : stalled + 1;
    }
    log(bot, `Could not reach the surface, stopped at ${bot.entity.position.floored()}.`);
    return false;
}

// (y1b) what the animals themselves tell: a young one, and a sheep without its wool (bit 16 of its wool field).
// Where a field is in the metadata differs between versions of the game (wool is 17 up to 1.21, 18 in 26.1), so
// it is looked up by name

const MILKED = ['cow', 'mooshroom', 'goat'];
// (y2b) what is sown on farmland and the plant that then stands there, and what a hoe turns to farmland
const SOWN = { wheat_seeds: 'wheat', carrot: 'carrots', potato: 'potatoes', beetroot_seeds: 'beetroots', melon_seeds: 'melon_stem', pumpkin_seeds: 'pumpkin_stem', torchflower_seeds: 'torchflower_crop', pitcher_pod: 'pitcher_crop' };
const TILLED = ['dirt', 'grass_block', 'dirt_path'];
const farmUse = (toolName, blockName) => (!!SOWN[toolName] && blockName === 'farmland') || (toolName.endsWith('_hoe') && TILLED.includes(blockName));
function metaField(bot, entity, key, fallback) {
    const index = bot.registry?.entitiesByName?.[entity.name]?.metadataKeys?.indexOf(key) ?? -1;
    return entity.metadata?.[index >= 0 ? index : fallback];
}

export async function useToolOn(bot, toolName, targetName, found=null, outcome=null) {
    assertActionOwner(bot);
    /**
     * Equip a tool and use it on the nearest target.
     * @param {MinecraftBot} bot
     * @param {string} toolName - item name of the tool to equip, or "hand" for no tool.
     * @param {string} targetName - entity type, block type, or "nothing" for no target
     * @param {{block: Block} | {entity: Entity}} found - the one block or entity to use it on. Defaults to the nearest of targetName.
     * @param {{progressed?: boolean} | null} outcome - optional object marked when the action changed the world or inventory.
     * @returns {Promise<boolean>} true if action succeeded
     */
    toolName = String(toolName ?? '').trim();
    if (/_pickaxe$/.test(toolName)) {
        log(bot, `Right-clicking with ${toolName} does not mine or break blocks. Use collectBlocks or breakBlockAt to mine it.`);
        return false;
    }
    if (found?.block) return await useToolOnBlock(bot, toolName, found.block, outcome);
    if (found?.entity) targetName = found.entity.name ?? found.entity.username ?? 'entity';
    if (toolName !== 'hand' && bot.game?.gameMode !== 'creative' &&
        !bot.inventory.slots.some(slot => slot?.name === toolName)) {
        log(bot, `You do not have any ${toolName} to use.`);
        return false;
    }

    targetName = targetName.toLowerCase();
    if (targetName === 'nothing') {
        const equipped = await equip(bot, toolName);
        if (!equipped) {
            return false;
        }
        await bot.activateItem();
        log(bot, `Used ${toolName}.`);
    } else if (found?.entity || world.isEntityType(targetName)) {
        // (y1b) of a type, the nearest one the tool does something to
        const isShorn = (e) => (Number(metaField(bot, e, 'wool', 17) ?? 0) & 0x10) !== 0;
        const fits = (e) => {
            if (e.name !== targetName) return false;
            if (toolName === 'shears' && e.name === 'sheep') return !(metaField(bot, e, 'baby', 16) === true) && !isShorn(e);
            if (toolName === 'bucket' && MILKED.includes(e.name)) return !(metaField(bot, e, 'baby', 16) === true);
            return true;
        };
        const given = !['shears', 'bucket', 'hand'].includes(toolName);
        const fed = bot._fed ?? (bot._fed = new Map());
        const justFed = (e) => Date.now() - (fed.get(e.id) ?? 0) < 45000;
        const entity = found?.entity ?? (given ? world.getNearestEntityWhere(bot, e => fits(e) && !justFed(e), 64) : null) ?? world.getNearestEntityWhere(bot, fits, 64);
        if (!entity) {
            const any = world.getNearestEntityWhere(bot, e => e.name === targetName, 64);
            log(bot, any ? `Could not find any ${targetName} that ${toolName} can be used on: ${toolName === 'shears' ? 'every one near is shorn or a lamb' : 'every one near is too young'}.` : `Could not find any ${targetName}.`);
            return false;
        }
        const reach = () => bot.entity.position.distanceTo(entity.position);
        const count = (name) => bot.inventory.items().filter(item => item.name === name).reduce((sum, item) => sum + item.count, 0);
        const milk_before = count('milk_bucket');
        const tool_before = count(toolName);
        for (let tries = 0; tries < 3 && !bot.interrupt_code && entityAlive(bot, entity) && (tries === 0 || reach() > 3); tries++)
            await goToPosition(bot, entity.position.x, entity.position.y, entity.position.z);
        if (bot.interrupt_code) return false;
        if (!entityAlive(bot, entity) || reach() > 4) {
            log(bot, `Could not get within reach of the ${targetName}.`);
            return false;
        }
        if (toolName === 'hand') {
            await bot.unequip('hand');
        }
        else {
            const equipped = await equip(bot, toolName);
            if (!equipped) return false;
        }
        await bot.lookAt(entity.position.offset(0, (entity.height ?? 1) * 0.6, 0), true);
        await bot.useOn(entity);
        if (toolName === 'shears' && entity.name === 'sheep') {
            for (let i = 0; i < 10 && !isShorn(entity) && !bot.interrupt_code; i++) await new Promise(resolve => setTimeout(resolve, 50));
            if (!isShorn(entity)) {
                log(bot, `Used ${toolName} on ${targetName}, but it was not shorn.`);
                return false;
            }
            if (outcome) outcome.progressed = true;
            await new Promise(resolve => setTimeout(resolve, 250));
            await pickupNearbyItems(bot);
        }
        else if (toolName === 'bucket' && MILKED.includes(entity.name)) {
            for (let i = 0; i < 10 && count('milk_bucket') <= milk_before && !bot.interrupt_code; i++) await new Promise(resolve => setTimeout(resolve, 50));
            if (count('milk_bucket') <= milk_before) {
                log(bot, `Used ${toolName} on ${targetName}, but got no milk.`);
                return false;
            }
            if (outcome) outcome.progressed = true;
        }
        else if (given) {
            for (let i = 0; i < 8 && count(toolName) >= tool_before && !bot.interrupt_code; i++) await new Promise(resolve => setTimeout(resolve, 50));
            fed.set(entity.id, Date.now());
            if (count(toolName) < tool_before) {
                if (outcome) outcome.progressed = true;
                log(bot, `Used ${toolName} on ${targetName}: it took it.`);
                return true;
            }
        }
        log(bot, `Used ${toolName} on ${targetName}.`);
    } else {
        let block;
        if (targetName === 'water' || targetName === 'lava') {
            let blocks = world.getNearestBlocksWhere(bot, block => block.name === targetName && block.metadata === 0, 64, 1);
            if (blocks.length === 0) {
                log(bot, `Could not find any source ${targetName}.`);
                return false;
            }
            block = blocks[0];
        }
        else if (farmUse(toolName, targetName)) {
            const bare = (b) => b.name === targetName && (!b.position || queryBlock(bot, b.position.offset(0, 1, 0))?.name === 'air');
            block = world.getNearestBlocksWhere(bot, bare, 64, 1)[0];
            if (!block && world.getNearestBlock(bot, targetName, 64)) {
                log(bot, `Could not find any ${targetName} with nothing on it to use ${toolName} on.`);
                return false;
            }
        }
        else {
            block = world.getNearestBlock(bot, targetName, 64);
        }
        if (!block) {
            log(bot, `Could not find any ${targetName}.`);
            return false;
        }
        return await useToolOnBlock(bot, toolName, block, outcome);
    }
    return true;
}

// ---- (x1b) filling a bucket ----
function clearLineTo(bot, eye, aim, source_pos) {
    const steps = Math.ceil(eye.distanceTo(aim) / 0.08);
    for (let i = 1; i < steps; i++) {
        const p = eye.plus(aim.minus(eye).scaled(i / steps)).floored();
        if (p.equals(source_pos)) return true;
        const block = queryBlock(bot, p);
        if (block && block.name !== 'air' && block.name !== 'cave_air' && block.name !== 'water' && block.name !== 'lava' && block.name !== 'bubble_column') return false;
        if (!block && unknownUnseen(bot, p)) return false;
    }
    return true;
}

function sourceAims(source_pos) {
    const aims = [[0.5, 0.8, 0.5], [0.5, 0.5, 0.5], [0.25, 0.8, 0.25], [0.75, 0.8, 0.25], [0.25, 0.8, 0.75], [0.75, 0.8, 0.75], [0.5, 0.2, 0.5]];
    return aims.map(([x, y, z]) => source_pos.offset(x, y, z));
}

const BUCKET_REACH = 4.3;
function aimsFrom(bot, eye, source_pos) {
    return sourceAims(source_pos).filter(aim => eye.distanceTo(aim) <= BUCKET_REACH && clearLineTo(bot, eye, aim, source_pos));
}
function aimFrom(bot, eye, source_pos) {
    return aimsFrom(bot, eye, source_pos)[0] ?? null;
}

function bucketVantages(bot, source_pos) {
    const HURTS = ['fire', 'soul_fire', 'lava', 'water', 'bubble_column', 'sweet_berry_bush', 'wither_rose', 'powder_snow', 'cobweb', 'cactus'];
    const BAD_FLOOR = ['magma_block', 'cactus', 'campfire', 'soul_campfire'];
    const open = (block) => block && block.boundingBox === 'empty' && !HURTS.includes(block.name) && block._properties?.waterlogged !== true;
    const shallow = (block) => block && block.name === 'water' && block.metadata > 0 && block.metadata < 8;
    const found = [];
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) for (let dy = -3; dy <= 4; dy++) {
        const feet = source_pos.offset(dx, dy, dz);
        if (feet.equals(source_pos)) continue;
        const floor = queryBlock(bot, feet.offset(0, -1, 0));
        if (!floor || floor.boundingBox !== 'block' || BAD_FLOOR.includes(floor.name)) continue;
        if (!floor.shapes?.length || floor.shapes.some(s => s[4] > 1) || !floor.shapes.some(s => s[0] <= 0.01 && s[2] <= 0.01 && s[3] >= 0.99 && s[5] >= 0.99 && s[4] >= 0.99)) continue;
        const at_feet = queryBlock(bot, feet);
        const wet = shallow(at_feet);
        if ((!open(at_feet) && !wet) || !open(queryBlock(bot, feet.offset(0, 1, 0)))) continue;
        const eye = feet.offset(0.5, 1.62, 0.5);
        const seen = aimsFrom(bot, eye, source_pos).length;
        if (seen === 0) continue;
        const by_lava = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([x, z]) => [0, -1].some(y => queryBlock(bot, feet.offset(x, y, z))?.name === 'lava'));
        const cost = (7 - seen) * 1.5 + feet.offset(0.5, 0, 0.5).distanceTo(bot.entity.position) * 0.5 + (by_lava ? 4 : 0) + (wet ? 6 : 0);
        found.push({ feet, cost });
    }
    return found.sort((a, b) => a.cost - b.cost).map(f => f.feet);
}

async function fillBucketFrom(bot, source) {
    const liquid = source.name;
    const full_name = `${liquid}_bucket`;
    const full = () => bot.inventory.items().filter(item => item.name === full_name).reduce((sum, item) => sum + item.count, 0);
    const before = full();
    const eyes = () => bot.entity.position.offset(0, 1.62, 0);
    const useIt = async (aim) => {
        if (!await equip(bot, 'bucket')) return false;
        await bot.lookAt(aim, true);
        await waitForTicks(bot, 2);
        const now_aim = aimFrom(bot, eyes(), source.position);
        if (!now_aim) return false;
        if (!now_aim.equals(aim)) { await bot.lookAt(now_aim, true); await waitForTicks(bot, 1); }
        bot.activateItem();
        for (let i = 0; i < 12 && full() <= before && !bot.interrupt_code; i++) await new Promise(resolve => setTimeout(resolve, 100));
        bot.deactivateItem?.();
        return full() > before;
    };
    const standing_dry = !bot.entity.isInWater && !bot.entity.isInLava && bot.entity.onGround;
    const here = standing_dry ? aimFrom(bot, eyes(), source.position) : null;
    if (here && await useIt(here)) { log(bot, `Filled a bucket with ${liquid}.`); return true; }
    const places = bucketVantages(bot, source.position);
    if (places.length === 0) return null;
    for (const feet of places.slice(0, 3)) {
        if (bot.interrupt_code) return false;
        await goToPosition(bot, feet.x + 0.5, feet.y, feet.z + 0.5, 0.3);
        if (bot.interrupt_code) return false;
        const aim = aimFrom(bot, eyes(), source.position);
        if (aim && await useIt(aim)) { log(bot, `Filled a bucket with ${liquid}.`); return true; }
        const still = queryBlock(bot, source.position);
        if (!still || still.name !== liquid || still.metadata !== 0) break;
    }
    log(bot, `The bucket came away empty from the ${liquid} at ${source.position.x}, ${source.position.y}, ${source.position.z}.`);
    return false;
}

export async function useToolOnBlock(bot, toolName, block, outcome=null) {
    assertActionOwner(bot);
    /**
     * Use a tool on a specific block.
     * @param {MinecraftBot} bot
     * @param {string} toolName - item name of the tool to equip, or "hand" for no tool.
     * @param {Block} block - the block reference to use the tool on.
     * @param {{progressed?: boolean} | null} outcome - optional object marked when the action changed the world or inventory.
     * @returns {Promise<boolean>} true if action succeeded
     */
    toolName = String(toolName ?? '').trim();
    if (/_pickaxe$/.test(toolName)) {
        log(bot, `Right-clicking with ${toolName} does not mine or break ${block.name}. Use collectBlocks or breakBlockAt to mine it.`);
        return false;
    }
    const filling = toolName === 'bucket' && (block.name === 'water' || block.name === 'lava');
    if (filling) {
        if (!bot.inventory.items().some(item => item.name === 'bucket')) {
            log(bot, 'You do not have an empty bucket.');
            return false;
        }
        const filled = await fillBucketFrom(bot, block);
        if (filled !== null) {
            if (filled && outcome) outcome.progressed = true;
            return filled;
        }
    }
    const full_name = `${block.name}_bucket`;
    const full_before = filling ? bot.inventory.items().filter(item => item.name === full_name).length : 0;

    const distance = toolName === 'water_bucket' && block.name !== 'lava' ? 1.5 : 2;
    const farm = farmUse(toolName, block.name);
    const eye = bot.entity.position.offset(0, 1.62, 0);
    if (!(farm && eye.distanceTo(block.position.offset(0.5, 1, 0.5)) <= 4))
        await goToPosition(bot, block.position.x, block.position.y, block.position.z, distance);
    await bot.lookAt(block.position.offset(0.5, 0.5, 0.5));

    const viewBlocked = () => {
        const blockInView = bot.blockAtCursor(5);
        const headPos = bot.entity.position.offset(0, bot.entity.height, 0);
        return blockInView &&
            !blockInView.position.equals(block.position) &&
            blockInView.position.distanceTo(headPos) < block.position.distanceTo(headPos);
    };
    const blockInView = bot.blockAtCursor(5);
    if (viewBlocked()) {
        log(bot, `Block ${blockInView.name} is in the way, moving closer...`);
        const nearbyPos = block.position.offset(Math.random() * 2 - 1, 0, Math.random() * 2 - 1);
        await goToPosition(bot, nearbyPos.x, nearbyPos.y, nearbyPos.z, 1);
        await bot.lookAt(block.position.offset(0.5, 0.5, 0.5));
        if (viewBlocked()) {
            const blockInView = bot.blockAtCursor(5);
            log(bot, `Block ${blockInView.name} is in the way, not using ${toolName}.`);
            return false;
        }
    }

    const equipped = await equip(bot, toolName);

    if (!equipped) {
        log(bot, `Could not equip ${toolName}.`);
        return false;
    }
    if (toolName.includes('bucket')) {
        await bot.activateItem();
    }
    else {
        await bot.activateBlock(block);
    }
    if (filling) {
        for (let i = 0; i < 12 && bot.inventory.items().filter(item => item.name === full_name).length <= full_before; i++) await new Promise(resolve => setTimeout(resolve, 100));
        if (bot.inventory.items().filter(item => item.name === full_name).length <= full_before) {
            log(bot, `Used ${toolName} on ${block.name}, but the bucket came away empty.`);
            return false;
        }
        if (outcome) outcome.progressed = true;
    }
    if (farm) {
        const done = () => SOWN[toolName] ? queryBlock(bot, block.position.offset(0, 1, 0))?.name === SOWN[toolName] : queryBlock(bot, block.position)?.name === 'farmland';
        for (let i = 0; i < 10 && !done() && !bot.interrupt_code; i++) await new Promise(resolve => setTimeout(resolve, 50));
        if (!done()) {
            log(bot, `Used ${toolName} on ${block.name} at ${block.position}, but ${SOWN[toolName] ? 'nothing was sown' : 'it was not tilled'}.`);
            return false;
        }
        if (outcome) outcome.progressed = true;
    }
    log(bot, `Used ${toolName} on ${block.name}.`);
    return true;
}

// ---- doors (the door_closing mode) ----
export const closable = (block) => (block.name.endsWith('door') && !block.name.startsWith('iron_')) || block.name.endsWith('fence_gate');
export const isTrapdoor = (block) => block.name.endsWith('trapdoor');

export function watchDoors(bot) {
    if (bot.doors_used) return true;
    if (typeof bot.activateBlock !== 'function') return false;
    bot.doors_used = new Map();
    bot._activateBlock = bot.activateBlock.bind(bot);
    bot.activateBlock = (block, ...rest) => {
        try {
            if (block?.position && closable(block)) {
                const properties = block.getProperties();
                const position = properties.half === 'upper' ? block.position.offset(0, -1, 0) : block.position.clone();
                const key = position.toString();
                if (typeof properties.open === 'boolean' && !bot.doors_used.has(key))
                    bot.doors_used.set(key, { position, open: properties.open, at: Date.now(), entered: false, sent: 0, tries: 0,
                        from: { x: bot.entity.position.x - position.x - 0.5, y: bot.entity.position.y + 0.9 - position.y - 0.5, z: bot.entity.position.z - position.z - 0.5 } });
            }
        } catch { /* a block with no properties is no door */ }
        return bot._activateBlock(block, ...rest);
    };
    return true;
}

export function standsOpen(bot, block) {
    const { facing, open } = block.getProperties();
    const solid = (dx, dz) => {
        const b = queryBlock(bot, block.position.offset(dx, 0, dz));
        return !!b && b.boundingBox === 'block' && !closable(b);
    };
    const frame_x = solid(1, 0) && solid(-1, 0), frame_z = solid(0, 1) && solid(0, -1);
    if (frame_x === frame_z) return open === true;
    const along_x = (facing === 'north' || facing === 'south') !== (open === true);
    return frame_x ? !along_x : along_x;
}
