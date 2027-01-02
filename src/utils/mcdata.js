import minecraftData from 'minecraft-data';
import settings from '../agent/settings.js';
import { guardBotActions } from '../agent/action_context.js';
import { createBot } from 'mineflayer';
import prismarine_items from 'prismarine-item';
import { pathfinder } from 'mineflayer-pathfinder';
import { plugin as pvp } from 'mineflayer-pvp';
import { plugin as collectblock } from 'mineflayer-collectblock';
import { loader as autoEat } from 'mineflayer-auto-eat';
import plugin from 'mineflayer-armor-manager';
import { watchAggro, watchDeaths } from '../agent/library/mobs.js';
import { startTickPhase } from './tick.js';
// Which mobs are enemies depends on what they have done to the bot, which is kept in mobs.js. The names stay here
// for the many callers of mc.isHostile.
export { isHuntable, isHostile, isNeutral, isHarmless, isBabyPiglin, isLitCreeper, noteAggro, metadataField, hasDied } from '../agent/library/mobs.js';
import { metadataField } from '../agent/library/mobs.js';
const armorManager = plugin;
let mc_version = settings.minecraft_version;
let mcdata = null;
let Item = null;

const FABRIC_REGISTRY_SYNC = 'fabric:registry/sync';
const FABRIC_REGISTRY_SYNC_COMPLETE = 'fabric:registry/sync/complete';

/**
 * Completes Fabric API's configuration-phase registry handshake.
 *
 * Fabric servers advertise the serverbound completion channel through
 * minecraft:register. Advertising the matching clientbound sync channel lets
 * Fabric send its registry map; Mineflayer can then finish configuration after
 * acknowledging that map. Servers without Fabric API are left untouched.
 */
function enableFabricRegistrySync(bot) {
    let registrySyncAdvertised = false;

    bot._client.on('custom_payload', (packet) => {
        const channels = Array.isArray(packet.data) ? packet.data : [];

        if (packet.channel === 'minecraft:register'
            && channels.includes(FABRIC_REGISTRY_SYNC_COMPLETE)
            && !registrySyncAdvertised) {
            registrySyncAdvertised = true;
            bot._client.write('custom_payload', {
                channel: 'minecraft:register',
                data: Buffer.from(FABRIC_REGISTRY_SYNC, 'ascii')
            });
            return;
        }

        if (packet.channel === FABRIC_REGISTRY_SYNC && registrySyncAdvertised) {
            bot._client.write('custom_payload', {
                channel: FABRIC_REGISTRY_SYNC_COMPLETE,
                data: Buffer.alloc(0)
            });
        }
    });
}

/**
 * @typedef {string} ItemName
 * @typedef {string} BlockName
*/

export const WOOL_COLORS = [
    'white',
    'orange',
    'magenta',
    'light_blue',
    'yellow',
    'lime',
    'pink',
    'gray',
    'light_gray',
    'cyan',
    'purple',
    'blue',
    'brown',
    'green',
    'red',
    'black'
];
// Doors a hand can open, read from the game data of the version the bot is on: every door but those that need
// redstone (NOT_BY_HAND, the rule actsWhenClicked uses), so a door a game update adds is found with no edit here.
// There is no game data before a bot logs in, and so no doors.
export function getHandOpenedDoors() {
    if (!mcdata) return [];
    return Object.keys(mcdata.blocksByName).filter(name => name.endsWith('_door') && !NOT_BY_HAND.has(name));
}


/**
 * Matches the bot's movement hitbox to what a Paper server simulates. Java/Paper use single-precision
 * floats for a player's width and height; prismarine-physics defaults are doubles, which can leave the
 * bot a fraction wider or taller than the server's collision box.
 */
export function matchServerHitbox(bot) {
    if (!bot?.physics) return;
    bot.physics.playerHalfWidth = Math.fround(0.6) / 2;
    bot.physics.playerHeight = Math.fround(1.8);
}

/**
 * After a death the bot turns to the first slot of its hotbar, as the game does. The server gives a player who comes back
 * a new body with that slot in hand, and mineflayer goes on with the one it had: the next block placed, or the next
 * hit, is then made with whatever lies in the first slot.
 */
export function firstSlotAfterDeath(bot) {
    let died = false;
    bot.on('death', () => { died = true; });
    bot.on('respawn', () => {
        if (died) bot.setQuickBarSlot(0);
        died = false;
    });
}

/**
 * Throttle position packets to avoid kicks on Paper/Spigot servers.
 * Paper enforces stricter packet rate limits than vanilla, causing ECONNRESET
 * when mineflayer sends position updates faster than 50ms apart.
 *
 * Only while the client does not end its own ticks. From 1.21.2 a client that does sends tick_end after
 * each tick's movement, so it sends at most one position packet per tick already. A packet held back by
 * the timer here would be written outside its tick, next to the following tick's own position packet,
 * and a newer server kicks that ("Invalid move player packet received").
 */
export function throttlePositionPackets(bot) {
    let lastPositionUpdate = 0;
    let pendingPositionPacket = null;
    let endsOwnTicks = false;
    const POSITION_THROTTLE_MS = 50;
    const originalWrite = bot._client.write.bind(bot._client);
    bot._client.write = function(name, data) {
        if (name === 'tick_end') {
            endsOwnTicks = true;
            // A packet still held back when the first tick_end comes would be written later, outside its
            // tick. It is dropped instead: a position packet says where the bot is, not how far it moved,
            // and the client sends the bot's position again in a later tick (at least once a second).
            if (pendingPositionPacket) {
                clearTimeout(pendingPositionPacket);
                pendingPositionPacket = null;
            }
        }
        if (!endsOwnTicks && (name === 'position' || name === 'position_look' || name === 'look')) {
            const now = Date.now();
            if (now - lastPositionUpdate < POSITION_THROTTLE_MS) {
                // Queue this packet so the last position update is never lost
                if (!pendingPositionPacket) {
                    pendingPositionPacket = setTimeout(() => {
                        pendingPositionPacket = null;
                        lastPositionUpdate = Date.now();
                        originalWrite(name, data);
                    }, POSITION_THROTTLE_MS - (now - lastPositionUpdate));
                }
                return;
            }
            lastPositionUpdate = now;
            if (pendingPositionPacket) {
                clearTimeout(pendingPositionPacket);
                pendingPositionPacket = null;
            }
        }
        return originalWrite(name, data);
    };
}

export function initBot(username) {
    mc_version = settings.minecraft_version;
    const options = {
        username: username,
        host: settings.host,
        port: settings.port,
        auth: settings.auth,
        version: mc_version,
        checkTimeoutInterval: 60000,  // 60s keep-alive check (default 30s) — reduces disconnects on slow servers
    };
    if (!mc_version || mc_version === "auto") {
        delete options.version;
    }
    // how many chunks around it the bot asks the server for. The server gives the smaller of this and its own
    // view-distance, so this is what keeps a bot's world small on a server that lets a player see far
    // (8 for settings from before there was one, like a saved session's; 0 leaves it to mineflayer, which asks for 12)
    const view_distance = settings.bot_view_distance ?? 8;
    if (view_distance > 0) options.viewDistance = view_distance;

    const bot = createBot(options);
    watchAggro(bot);
    watchDeaths(bot);
    // what acts before the pathfinder and the other plugins in a tick: see tick.js
    startTickPhase(bot, 'early');
    bot._client.on('login', packet => {
        const seed = packet.worldState?.hashedSeed ?? packet.hashedSeed;
        if (seed != null) bot.worldIdentity = String(seed);
    });

    enableFabricRegistrySync(bot);

    throttlePositionPackets(bot);

    // Suppress PartialReadError for non-critical packets
    // Paper servers sometimes send packets that node-minecraft-protocol
    // can't fully parse (scoreboard, resource_pack, custom_payload, etc.)
    // These errors crash the bot but the packets aren't needed for gameplay
    const originalEmit = bot._client.emit.bind(bot._client);
    bot._client.emit = function(event, ...args) {
        if (event === 'error' && args[0]) {
            const err = args[0];
            const errStr = err instanceof Error ? err.message : String(err);
            if (errStr.includes('PartialReadError')) {
                console.warn('[mcdata] Suppressed PartialReadError:', errStr.substring(0, 120));
                return true; // Swallow the error
            }
        }
        return originalEmit(event, ...args);
    };

    bot.loadPlugin(pathfinder);
    bot.loadPlugin(pvp);
    bot.loadPlugin(collectblock);
    bot.loadPlugin(autoEat);
    bot.loadPlugin(armorManager); // auto equip armor
    // Plugins are injected on inject_allowed. The late phase must attach its physicsTick listener after
    // pathfinder and pvp have attached theirs, so it is started only once injection has happened. The
    // handler arrays exist already from the early phase, so late handlers registered before that are kept.
    bot.once('inject_allowed', () => startTickPhase(bot, 'late'));
    bot.once('spawn', () => guardBotActions(bot));
    bot.once('resourcePack', () => {
        bot.acceptResourcePack();
    });

    bot.on('login', () => {
        matchServerHitbox(bot);
        if (!settings.minecraft_version || settings.minecraft_version === 'auto') {
            mc_version = bot.version;
        } else {
            mc_version = settings.minecraft_version;
        }
        mcdata = minecraftData(mc_version);
        Item = prismarine_items(mc_version);
    });
    bot.on('spawn', () => matchServerHitbox(bot));
    firstSlotAfterDeath(bot);

    return bot;
}

// blocks that don't work with collectBlock, need to be manually collected
export function mustCollectManually(blockName) {
    // all crops (that aren't normal blocks), torches, buttons, levers, redstone,
    const full_names = ['wheat', 'carrots', 'potatoes', 'beetroots', 'nether_wart', 'cocoa', 'sugar_cane', 'kelp', 'short_grass', 'fern', 'tall_grass', 'bamboo',
        'poppy', 'dandelion', 'blue_orchid', 'allium', 'azure_bluet', 'oxeye_daisy', 'cornflower', 'lilac', 'wither_rose', 'lily_of_the_valley', 'wither_rose',
        'lever', 'redstone_wire', 'lantern'];
    const partial_names = ['sapling', 'torch', 'button', 'carpet', 'pressure_plate', 'mushroom', 'tulip', 'bush', 'vines', 'fern'];
    return full_names.includes(blockName.toLowerCase()) || partial_names.some(partial => blockName.toLowerCase().includes(partial));
}

// Blocks that do something when a player clicks them with a block in hand: open a screen, toggle, turn,
// take an item, or let the player lie down. A block placed against one of these needs a sneak, or the click
// uses the block instead and nothing is placed. Named exactly, or by the endings a whole family shares.
const ACTS_WHEN_CLICKED = new Set(['chest', 'trapped_chest', 'ender_chest', 'barrel', 'shulker_box',
    'crafting_table', 'smithing_table', 'cartography_table', 'loom', 'stonecutter', 'grindstone',
    'furnace', 'blast_furnace', 'smoker', 'enchanting_table', 'brewing_stand', 'beacon', 'anvil', 'chipped_anvil',
    'damaged_anvil', 'hopper', 'dispenser', 'dropper', 'crafter', 'lectern', 'chiseled_bookshelf', 'decorated_pot',
    'lever', 'repeater', 'comparator', 'daylight_detector', 'note_block', 'jukebox', 'bell', 'cake', 'composter',
    'respawn_anchor', 'redstone_wire', 'dragon_egg', 'command_block', 'chain_command_block',
    'repeating_command_block', 'structure_block', 'jigsaw']);
// Doors and trapdoors open by hand but the iron ones; a block ending in one of these is one of a family.
const ACTS_WHEN_CLICKED_ENDINGS = ['_shulker_box', '_bed', '_door', '_trapdoor', '_fence_gate', '_button',
    '_sign', '_hanging_sign', '_shelf', '_candle_cake'];
const NOT_BY_HAND = new Set(['iron_door', 'iron_trapdoor']);

/** Does a click on this block use it, rather than build off it? */
export function actsWhenClicked(blockName) {
    if (!blockName || NOT_BY_HAND.has(blockName)) return false;
    return ACTS_WHEN_CLICKED.has(blockName) || ACTS_WHEN_CLICKED_ENDINGS.some(ending => blockName.endsWith(ending));
}

// A villager's job, by the number its villager data gives.
const VILLAGER_PROFESSIONS = ['Unemployed', 'Armorer', 'Butcher', 'Cartographer', 'Cleric', 'Farmer', 'Fisherman',
    'Fletcher', 'Leatherworker', 'Librarian', 'Mason', 'Nitwit', 'Shepherd', 'Toolsmith', 'Weaponsmith'];

/**
 * What a villager is, read from its entity: { baby, profession, level }, or null for an entity that is no
 * villager. The profession is null when it can't be known: a baby the server sent no job for.
 */
export function villagerOf(entity) {
    if (entity?.name !== 'villager') return null;
    const metadata = entity.metadata ?? {};
    // The protocol sends whether it is a baby as a boolean, and some versions as a number.
    const baby_field = metadataField(entity, 'baby');
    const baby = baby_field === true || baby_field === 1;
    // The job and level are kept together, in entry 18 of the metadata up to Minecraft 1.21 and in 19
    // from 26.1, which added an entry before it. So look for the entry shaped like villager data. It is never
    // a bare number: from 26.1 entry 18 is a count that runs down while a villager shakes its head, so it is
    // not read as a job.
    const data = Object.values(metadata)
        .find(value => value && typeof value === 'object' && value.villagerProfession !== undefined);
    if (data) return { baby, profession: VILLAGER_PROFESSIONS[data.villagerProfession] ?? 'Unknown', level: data.level || 1 };
    // A server sends only the entries that differ from what a new mob starts with, and a villager starts
    // with no job, as a novice. So a grown villager the server sent no job for has none.
    if (entity.metadata && !baby) return { baby, profession: 'Unemployed', level: 1 };
    return { baby, profession: null, level: null };
}

// The three air blocks Minecraft has. A plain name test (includes('air')) also matches *_stairs.
const AIR_BLOCKS = new Set(['air', 'cave_air', 'void_air']);
export function isAir(blockName) {
    return AIR_BLOCKS.has(blockName);
}

// Snow in each of its block forms: a layer, a full block, and powder snow. All of them break by hand in a moment,
// though a layer and a block drop nothing without a shovel.
const SNOW_BLOCKS = new Set(['snow', 'snow_block', 'powder_snow']);
export function isSnow(blockName) {
    return SNOW_BLOCKS.has(blockName);
}

// The game's own names carry a `minecraft:` namespace, which models often write. The data is keyed by the
// bare name, so the namespace is dropped before a lookup.
export function normalizeMinecraftName(name) {
    return typeof name === 'string' && name.startsWith('minecraft:') ? name.slice('minecraft:'.length) : name;
}

// Items that place a block of another name. The inventory holds the item; the
// world, the registry states and /setblock use the block's name.
const PLACED_BLOCKS = {
    redstone: 'redstone_wire', string: 'tripwire', wheat_seeds: 'wheat', beetroot_seeds: 'beetroots',
    carrot: 'carrots', potato: 'potatoes', melon_seeds: 'melon_stem', pumpkin_seeds: 'pumpkin_stem',
    torchflower_seeds: 'torchflower_crop', pitcher_pod: 'pitcher_crop', sweet_berries: 'sweet_berry_bush',
    cocoa_beans: 'cocoa', glow_berries: 'cave_vines', water_bucket: 'water', lava_bucket: 'lava',
    powder_snow_bucket: 'powder_snow',
};
const PLACING_ITEMS = Object.fromEntries(Object.entries(PLACED_BLOCKS).map(([item, block]) => [block, item]));
/** The block an item or block name puts in the world. */
export const placedBlockName = name => PLACED_BLOCKS[name] ?? name;
/** The item to hold, or to have, to place an item or block name. */
export const placingItemName = name => PLACING_ITEMS[name] ?? name;

export function getItemId(itemName) {
    let item = mcdata.itemsByName[normalizeMinecraftName(itemName)];
    if (item) {
        return item.id;
    }
    return null;
}

export function getItemName(itemId) {
    let item = mcdata.items[itemId];
    if (item) {
        return item.name;
    }
    return null;
}

export function getBlockId(blockName) {
    let block = mcdata.blocksByName[normalizeMinecraftName(blockName)];
    if (block) {
        return block.id;
    }
    return null;
}

export function getBlockName(blockId) {
    let block = mcdata.blocks[blockId];
    if (block) {
        return block.name;
    }
    return null;
}

export function getEntityId(entityName) {
    let entity = mcdata.entitiesByName[entityName];
    if (entity) {
        return entity.id;
    }
    return null;
}

export function getAllItems(ignore) {
    if (!ignore) {
        ignore = [];
    }
    let items = [];
    for (const itemId in mcdata.items) {
        const item = mcdata.items[itemId];
        if (!ignore.includes(item.name)) {
            items.push(item);
        }
    }
    return items;
}

export function getAllItemIds(ignore) {
    const items = getAllItems(ignore);
    let itemIds = [];
    for (const item of items) {
        itemIds.push(item.id);
    }
    return itemIds;
}

export function getAllBlocks(ignore) {
    if (!ignore) {
        ignore = [];
    }
    let blocks = [];
    for (const blockId in mcdata.blocks) {
        const block = mcdata.blocks[blockId];
        if (!ignore.includes(block.name)) {
            blocks.push(block);
        }
    }
    return blocks;
}

export function getAllBlockIds(ignore) {
    const blocks = getAllBlocks(ignore);
    let blockIds = [];
    for (const block of blocks) {
        blockIds.push(block.id);
    }
    return blockIds;
}

// Name fragments are useful input, but catalogue validation requires an exact item or block name.
// Prefer names that begin with the fragment, and among those the ones most recipes use: "iron" is far more often
// iron_ingot than iron_axe. Sort all matches before applying the result limit.
function rankNameMatches(names, needle, limit) {
    const maximum = Number.isSafeInteger(limit) ? Math.min(200, Math.max(0, limit)) : 25;
    if (maximum === 0) return [];
    const uses = recipeUses();
    const usesOf = name => (name.startsWith(needle) && uses.get(name)) || 0;
    return [...new Set(names)]
        .sort((a, b) => {
            const prefixOrder = Number(!a.startsWith(needle)) - Number(!b.startsWith(needle));
            return prefixOrder || usesOf(b) - usesOf(a) || (a < b ? -1 : a > b ? 1 : 0);
        })
        .slice(0, maximum);
}

// How many crafting recipes each item is an ingredient of, by the item's name.
function recipeUses() {
    const uses = new Map();
    for (const recipe of Object.values(mcdata.recipes).flat()) {
        for (const id of new Set(recipe.ingredients ?? recipe.inShape?.flat() ?? [])) {
            const name = getItemName(id);
            if (name) uses.set(name, (uses.get(name) ?? 0) + 1);
        }
    }
    return uses;
}

export function matchItemNames(query, limit = 25) {
    const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
    if (!/[a-z0-9]/.test(needle)) return [];
    const names = Object.values(mcdata.items)
        .map(item => item?.name)
        .filter(name => typeof name === 'string' && name.includes(needle));
    return rankNameMatches(names, needle, limit);
}

export function matchBlockNames(query, limit = 25) {
    const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
    if (!/[a-z0-9]/.test(needle)) return [];
    const names = Object.values(mcdata.blocks)
        .map(block => block?.name)
        .filter(name => typeof name === 'string' && name.includes(needle));
    return rankNameMatches(names, needle, limit);
}

// This reports catalogue entries that contain the supplied text; it is not fuzzy typo correction.
export function matchingNameHint(name, kind, limit = 5) {
    if (!['items', 'blocks', 'both'].includes(kind)) {
        throw new TypeError("kind must be 'items', 'blocks', or 'both'");
    }
    const maximum = Number.isSafeInteger(limit) ? Math.min(200, Math.max(0, limit)) : 5;
    if (maximum === 0) return '';
    const needle = typeof name === 'string' ? name.trim().toLowerCase() : '';
    if (!/[a-z0-9]/.test(needle)) return '';
    const pools = kind === 'items' ? [matchItemNames(needle, maximum)]
        : kind === 'blocks' ? [matchBlockNames(needle, maximum)]
        : [matchItemNames(needle, maximum), matchBlockNames(needle, maximum)];
    const matches = rankNameMatches(pools.flat(), needle, maximum);
    const label = kind === 'both' ? 'items or blocks' : kind;
    return matches.length
        ? ` Matching ${label} containing "${needle}": ${matches.join(', ')}.`
        : '';
}

export function getAllBiomes() {
    return mcdata.biomes;
}

export function getItemCraftingRecipes(itemName) {
    let itemId = getItemId(itemName);
    if (!mcdata.recipes[itemId]) {
        return null;
    }

    let recipes = [];
    for (let r of mcdata.recipes[itemId]) {
        let recipe = {};
        let ingredients = [];
        if (r.ingredients) {
            ingredients = r.ingredients;
        } else if (r.inShape) {
            ingredients = r.inShape.flat();
        }
        for (let ingredient of ingredients) {
            let ingredientName = getItemName(ingredient);
            if (ingredientName === null) continue;
            if (!recipe[ingredientName])
                recipe[ingredientName] = 0;
            recipe[ingredientName]++;
        }
        recipes.push([
            recipe,
            {craftedCount : r.result.count}
        ]);
    }
    // sort recipes by if their ingredients include common items
    const commonItems = ['oak_planks', 'oak_log', 'coal', 'cobblestone'];
    recipes.sort((a, b) => {
        let commonCountA = Object.keys(a[0]).filter(key => commonItems.includes(key)).reduce((acc, key) => acc + a[0][key], 0);
        let commonCountB = Object.keys(b[0]).filter(key => commonItems.includes(key)).reduce((acc, key) => acc + b[0][key], 0);
        return commonCountB - commonCountA;
    });

    return recipes;
}

/**
 * The recipe for an item that the least is missing for, going by what the bot carries. What it can craft from what it
 * carries is as good as had: with birch logs in the bag, a chest is birch planks away. The first recipe, the one of
 * the most common items, stands unless something carried speaks for another.
 * @param {string} itemName
 * @param {Object<string, number>} carried - how many of each item the bot has
 * @param {number} [count] - how many of the item are wanted
 * @param {Set<string>} [without] - items a recipe may not take
 * @returns {[Object<string, number>, {craftedCount: number}]|null} as `getItemCraftingRecipes` has it, or null for none
 */
export function closestRecipe(itemName, carried, count = 1, without = new Set()) {
    const recipes = (getItemCraftingRecipes(itemName) ?? []).filter(([needs]) => !Object.keys(needs).some(name => without.has(name)));
    const inBag = name => carried[name] || 0;
    const craftable = name => Math.max(0, ...(getItemCraftingRecipes(name) ?? []).map(([needs, { craftedCount }]) =>
        craftedCount * Math.floor(Math.min(...Object.entries(needs).map(([part, number]) => inBag(part) / number)))));
    let closest = null, least = Infinity;
    for (const recipe of recipes) {
        const [needs, { craftedCount }] = recipe;
        let missing = 0, wanted = 0;
        for (const [name, number] of Object.entries(needs)) {
            const need = number * Math.ceil(count / craftedCount);
            const short = Math.max(0, need - inBag(name));
            wanted += need;
            missing += short && Math.max(0, short - craftable(name));
        }
        if (closest && (missing >= least || missing === wanted)) continue;
        closest = recipe;
        least = missing;
    }
    return closest;
}

export function isSmeltable(itemName) {
    const misc_smeltables = ['beef', 'chicken', 'cod', 'mutton', 'porkchop', 'rabbit', 'salmon', 'tropical_fish', 'potato', 'kelp', 'sand', 'cobblestone', 'clay_ball'];
    return itemName.includes('raw') || itemName.includes('log') || misc_smeltables.includes(itemName);
}

export function getSmeltingFuel(bot) {
    let fuel = bot.inventory.items().find(i => i.name === 'coal' || i.name === 'charcoal' || i.name === 'blaze_rod');
    if (fuel)
        return fuel;
    fuel = bot.inventory.items().find(i => i.name.includes('log') || i.name.includes('planks'));
    if (fuel)
        return fuel;
    return bot.inventory.items().find(i => i.name === 'coal_block' || i.name === 'lava_bucket');
}

export function getFuelSmeltOutput(fuelName) {
    if (fuelName === 'coal' || fuelName === 'charcoal')
        return 8;
    if (fuelName === 'blaze_rod')
        return 12;
    if (fuelName.includes('log') || fuelName.includes('planks'))
        return 1.5;
    if (fuelName === 'coal_block')
        return 80;
    if (fuelName === 'lava_bucket')
        return 100;
    return 0;
}

export function getItemSmeltingIngredient(itemName) {
    return {    
        baked_potato: 'potato',
        steak: 'raw_beef',
        cooked_chicken: 'raw_chicken',
        cooked_cod: 'raw_cod',
        cooked_mutton: 'raw_mutton',
        cooked_porkchop: 'raw_porkchop',
        cooked_rabbit: 'raw_rabbit',
        cooked_salmon: 'raw_salmon',
        dried_kelp: 'kelp',
        iron_ingot: 'raw_iron',
        gold_ingot: 'raw_gold',
        copper_ingot: 'raw_copper',
        glass: 'sand'
    }[itemName];
}

export function getItemBlockSources(itemName) {
    let itemId = getItemId(itemName);
    let sources = [];
    for (let block of getAllBlocks()) {
        if (block.drops.includes(itemId)) {
            sources.push(block.name);
        }
    }
    return sources;
}

export function getItemAnimalSource(itemName) {
    return {    
        raw_beef: 'cow',
        raw_chicken: 'chicken',
        raw_cod: 'cod',
        raw_mutton: 'sheep',
        raw_porkchop: 'pig',
        raw_rabbit: 'rabbit',
        raw_salmon: 'salmon',
        leather: 'cow',
        wool: 'sheep'
    }[itemName];
}

export function getBlockTool(blockName) {
    let block = mcdata.blocksByName[blockName];
    if (!block || !block.harvestTools) {
        return null;
    }
    return getItemName(Object.keys(block.harvestTools)[0]);  // Double check first tool is always simplest
}

export function makeItem(name, amount=1) {
    return new Item(getItemId(name), amount);
}

/**
 * Returns the number of ingredients required to use the recipe once.
 * 
 * @param {Recipe} recipe
 * @returns {Object<mc.ItemName, number>} an object describing the number of each ingredient.
 */
export function ingredientsFromPrismarineRecipe(recipe) {
    let requiredIngedients = {};
    if (recipe.inShape)
        for (const ingredient of recipe.inShape.flat()) {
            if(ingredient.id<0) continue; //prismarine-recipe uses id -1 as an empty crafting slot
            const ingredientName = getItemName(ingredient.id);
            requiredIngedients[ingredientName] ??=0;
            requiredIngedients[ingredientName] += ingredient.count;
        }
    if (recipe.ingredients)
        for (const ingredient of recipe.ingredients) {
            if(ingredient.id<0) continue;
            const ingredientName = getItemName(ingredient.id);
            requiredIngedients[ingredientName] ??=0;
            requiredIngedients[ingredientName] -= ingredient.count;
            //Yes, the `-=` is intended.
            //prismarine-recipe uses positive numbers for the shaped ingredients but negative for unshaped.
            //Why this is the case is beyond my understanding.
        }
    return requiredIngedients;
}

/**
 * Calculates the number of times an action, such as a crafing recipe, can be completed before running out of resources.
 * @template T - doesn't have to be an item. This could be any resource.
 * @param {Object.<T, number>} availableItems - The resources available; e.g, `{'cobble_stone': 7, 'stick': 10}`
 * @param {Object.<T, number>} requiredItems - The resources required to complete the action once; e.g, `{'cobble_stone': 3, 'stick': 2}`
 * @param {boolean} discrete - Is the action discrete?
 * @returns {{num: number, limitingResource: (T | null)}} the number of times the action can be completed and the limmiting resource; e.g `{num: 2, limitingResource: 'cobble_stone'}`
 */
export function calculateLimitingResource(availableItems, requiredItems, discrete=true) {
    let limitingResource = null;
    let num = Infinity;
    for (const itemType in requiredItems) {
        if (availableItems[itemType] < requiredItems[itemType] * num) {
            limitingResource = itemType;
            num = availableItems[itemType] / requiredItems[itemType];
        }
    }
    if(discrete) num = Math.floor(num);
    return {num, limitingResource};
}

/**
 * Plans how to make something `num` times when several recipes make it, such as sticks from oak or birch
 * planks, or torches from coal or charcoal. Each step takes the first recipe that can make all that is
 * still wanted, or else the one that can make the most, and the next step works from what is left. So one
 * recipe does it all when one can, and otherwise the others make up the rest. Recipes that share an
 * ingredient (the stick of a torch) draw on the same count of it. When sharing ingredients in different
 * ratios makes that greedy choice fall short (magenta dye), it uses the combination that makes the most.
 * @template T - doesn't have to be an item. This could be any resource.
 * @param {Object.<T, number>} availableItems - The resources available; e.g, `{'oak_planks': 2, 'birch_planks': 4}`
 * @param {Object.<T, number>[]} recipes - The resources each recipe takes once, in the order to prefer them; e.g, `[{'oak_planks': 2}, {'birch_planks': 2}]`
 * @param {number} num - The number of times to craft, over all the recipes.
 * @returns {{crafts: {recipe: number, num: number}[], num: number, limitingResources: T[]}} the steps, each a
 * recipe's place in `recipes` and how many times to craft it; how many times they craft in all; and, when that
 * falls short of `num`, the resource each recipe ran out of; e.g, `{crafts: [{recipe: 1, num: 2}, {recipe: 0, num: 1}], num: 3, limitingResources: []}`
 */
export function planCrafts(availableItems, recipes, num) {
    const left = { ...availableItems };
    // A resource the inventory doesn't list counts as none.
    const limitOf = required => calculateLimitingResource(
        Object.fromEntries(Object.keys(required).map(name => [name, left[name] ?? 0])), required);
    const crafts = [];
    let made = 0;
    // Each step either makes all that is still wanted or uses up its recipe, so there is at most one step
    // for each recipe.
    for (let step = 0; step < recipes.length && made < num; step++) {
        let best = null;
        let bestLimit = null;
        for (let i = 0; i < recipes.length; i++) {
            const limit = limitOf(recipes[i]);
            if (!bestLimit || limit.num > bestLimit.num) {
                best = i;
                bestLimit = limit;
            }
            if (bestLimit.num >= num - made) break;
        }
        if (!bestLimit || bestLimit.num <= 0) break;
        const times = Math.min(bestLimit.num, num - made);
        crafts.push({ recipe: best, num: times });
        made += times;
        for (const [name, count] of Object.entries(recipes[best]))
            left[name] = (left[name] ?? 0) - count * times;
    }
    if (made >= num) return { crafts, num: made, limitingResources: [] };

    // Greedy can choose the wrong recipe when recipes share ingredients in different ratios (magenta dye is
    // one); keep the greedy plan unless an optimal plan makes more.
    const best = bestCrafts(availableItems, recipes, num);
    if (best.num <= made) {
        const limitingResources = [...new Set(recipes.map(required => limitOf(required).limitingResource).filter(name => name !== null))];
        return { crafts, num: made, limitingResources };
    }
    const remaining = { ...availableItems };
    for (const step of best.crafts)
        for (const [name, count] of Object.entries(recipes[step.recipe]))
            remaining[name] = (remaining[name] ?? 0) - count * step.num;
    const limitOfRemaining = required => calculateLimitingResource(
        Object.fromEntries(Object.keys(required).map(name => [name, remaining[name] ?? 0])), required);
    const limitingResources = best.num < num
        ? [...new Set(recipes.map(required => limitOfRemaining(required).limitingResource).filter(name => name !== null))]
        : [];
    return { crafts: best.crafts, num: best.num, limitingResources };
}

/** The most crafts `num` allows when recipes share ingredients; recipes using none are independent. */
function bestCrafts(availableItems, recipes, num) {
    const entries = recipes.map(recipe => Object.entries(recipe).filter(([, count]) => count > 0));
    const uses = new Map();
    for (const recipe of entries)
        for (const [name] of recipe) uses.set(name, (uses.get(name) ?? 0) + 1);
    const sharedNames = [...uses].filter(([, count]) => count > 1).map(([name]) => name);
    const sharedAt = new Map(sharedNames.map((name, i) => [name, i]));
    const available = name => Math.max(0, Math.floor(Number(availableItems[name] ?? 0)));
    const sharedLeft = sharedNames.map(available);
    const independent = [];
    const coupled = [];
    entries.forEach((recipe, index) => {
        let uniqueCap = Infinity;
        const shared = [];
        for (const [name, count] of recipe) {
            if (sharedAt.has(name)) shared.push([sharedAt.get(name), count]);
            else uniqueCap = Math.min(uniqueCap, Math.floor(available(name) / count));
        }
        const sharedCap = shared.reduce((cap, [at, count]) => Math.min(cap, Math.floor(sharedLeft[at] / count)), Infinity);
        const max = Math.min(num, uniqueCap, sharedCap);
        if (!(max > 0)) return;
        if (shared.length) coupled.push({ index, max, shared });
        else independent.push({ index, max });
    });
    const independentTotal = independent.reduce((sum, recipe) => sum + recipe.max, 0);
    const target = Math.min(num, coupled.reduce((sum, recipe) => sum + recipe.max, 0));
    const N = coupled.length;
    const memo = new Map();
    const solve = (i, remaining, avail) => {
        if (i >= N || remaining <= 0) return 0;
        const key = `${i}|${remaining}|${avail.join(',')}`;
        const cached = memo.get(key);
        if (cached !== undefined) return cached;
        const recipe = coupled[i];
        let maxTimes = Math.min(remaining, recipe.max);
        for (const [at, count] of recipe.shared) maxTimes = Math.min(maxTimes, Math.floor(avail[at] / count));
        let best = solve(i + 1, remaining, avail);
        for (let times = maxTimes; times > 0 && best < remaining; times--) {
            const next = avail.slice();
            for (const [at, count] of recipe.shared) next[at] -= count * times;
            best = Math.max(best, times + solve(i + 1, remaining - times, next));
        }
        memo.set(key, best);
        return best;
    };
    const sharedMade = solve(0, target, sharedLeft);
    const counts = [];
    const allocate = (i, remaining, avail) => {
        if (i >= N || remaining <= 0) return;
        const goal = solve(i, remaining, avail);
        if (goal <= 0) return;
        const recipe = coupled[i];
        let maxTimes = Math.min(remaining, recipe.max);
        for (const [at, count] of recipe.shared) maxTimes = Math.min(maxTimes, Math.floor(avail[at] / count));
        for (let times = maxTimes; times >= 0; times--) {
            const next = avail.slice();
            for (const [at, count] of recipe.shared) next[at] -= count * times;
            if (times + solve(i + 1, remaining - times, next) === goal) {
                if (times) counts.push({ recipe: recipe.index, num: times });
                allocate(i + 1, remaining - times, next);
                return;
            }
        }
    };
    allocate(0, target, sharedLeft);
    const total = Math.min(num, sharedMade + independentTotal);
    let wanted = total - sharedMade;
    for (const recipe of [...independent].sort((a, b) => b.max - a.max || a.index - b.index)) {
        if (wanted <= 0) break;
        const times = Math.min(recipe.max, wanted);
        if (times) counts.push({ recipe: recipe.index, num: times });
        wanted -= times;
    }
    counts.sort((a, b) => a.recipe - b.recipe);
    return { crafts: counts, num: total };
}

let loopingItems = new Set();

export function initializeLoopingItems() {

    loopingItems = new Set(['coal',
        'wheat',
        'bone_meal',
        'diamond',
        'emerald',
        'raw_iron',
        'raw_gold',
        'redstone',
        'blue_wool',
        'packed_mud',
        'raw_copper',
        'iron_ingot',
        'dried_kelp',
        'gold_ingot',
        'slime_ball',
        'black_wool',
        'quartz_slab',
        'copper_ingot',
        'lapis_lazuli',
        'honey_bottle',
        'rib_armor_trim_smithing_template',
        'eye_armor_trim_smithing_template',
        'vex_armor_trim_smithing_template',
        'dune_armor_trim_smithing_template',
        'host_armor_trim_smithing_template',
        'tide_armor_trim_smithing_template',
        'wild_armor_trim_smithing_template',
        'ward_armor_trim_smithing_template',
        'coast_armor_trim_smithing_template',
        'spire_armor_trim_smithing_template',
        'snout_armor_trim_smithing_template',
        'shaper_armor_trim_smithing_template',
        'netherite_upgrade_smithing_template',
        'raiser_armor_trim_smithing_template',
        'sentry_armor_trim_smithing_template',
        'silence_armor_trim_smithing_template',
        'wayfinder_armor_trim_smithing_template']);
}


/**
 * Gets a detailed plan for crafting an item considering current inventory
 */
export function getDetailedCraftingPlan(targetItem, count = 1, current_inventory = {}) {
    initializeLoopingItems();
    const itemIsValid = getItemId(targetItem) != null;
    if (!targetItem || count <= 0 || !itemIsValid) {
        const hint = itemIsValid ? '' : matchingNameHint(targetItem, 'items');
        return `Invalid input. Please provide a valid item name and positive count.${hint}`;
    }

    if (isBaseItem(targetItem)) {
        const available = current_inventory[targetItem] || 0;
        if (available >= count) return "You have all required items already in your inventory!";
        return `${targetItem} is a base item, you need to find ${count - available} more in the world`;
    }

    const inventory = { ...current_inventory };
    const leftovers = {};
    const plan = craftItem(targetItem, count, inventory, leftovers);
    return formatPlan(targetItem, plan);
}

function isBaseItem(item) {
    return loopingItems.has(item) || getItemCraftingRecipes(item) === null;
}

// `making` holds the items this one is wanted for: a recipe that takes one of those leads nowhere.
function craftItem(item, count, inventory, leftovers, crafted = { required: {}, steps: [], leftovers: {} }, making = new Set()) {
    // Check available inventory and leftovers first
    const availableInv = inventory[item] || 0;
    const availableLeft = leftovers[item] || 0;
    const totalAvailable = availableInv + availableLeft;

    if (totalAvailable >= count) {
        // Use leftovers first, then inventory
        const useFromLeft = Math.min(availableLeft, count);
        leftovers[item] = availableLeft - useFromLeft;
        
        const remainingNeeded = count - useFromLeft;
        if (remainingNeeded > 0) {
            inventory[item] = availableInv - remainingNeeded;
        }
        return crafted;
    }

    // Use whatever is available
    const stillNeeded = count - totalAvailable;
    if (availableLeft > 0) leftovers[item] = 0;
    if (availableInv > 0) inventory[item] = 0;

    if (isBaseItem(item)) {
        crafted.required[item] = (crafted.required[item] || 0) + stillNeeded;
        return crafted;
    }

    making = new Set([...making, item]);
    const have = { ...inventory };
    for (const [name, number] of Object.entries(leftovers)) have[name] = (have[name] || 0) + number;
    const recipe = closestRecipe(item, have, stillNeeded, making);
    if (!recipe) {
        crafted.required[item] = (crafted.required[item] || 0) + stillNeeded;
        return crafted;
    }

    const [ingredients, result] = recipe;
    const craftedPerRecipe = result.craftedCount;
    const batchCount = Math.ceil(stillNeeded / craftedPerRecipe);
    const totalProduced = batchCount * craftedPerRecipe;

    // Add excess to leftovers
    if (totalProduced > stillNeeded) {
        leftovers[item] = (leftovers[item] || 0) + (totalProduced - stillNeeded);
    }

    // Process each ingredient
    for (const [ingredientName, ingredientCount] of Object.entries(ingredients)) {
        const totalIngredientNeeded = ingredientCount * batchCount;
        craftItem(ingredientName, totalIngredientNeeded, inventory, leftovers, crafted, making);
    }

    // Add crafting step
    const stepIngredients = Object.entries(ingredients)
        .map(([name, amount]) => `${amount * batchCount} ${name}`)
        .join(' + ');
    crafted.steps.push(`Craft ${stepIngredients} -> ${totalProduced} ${item}`);

    return crafted;
}

function formatPlan(targetItem, { required, steps, leftovers }) {
    const lines = [];

    if (Object.keys(required).length > 0) {
        lines.push('You are missing the following items:');
        Object.entries(required).forEach(([item, count]) => 
            lines.push(`- ${count} ${item}`));
        lines.push('\nOnce you have these items, here\'s your crafting plan:');
    } else {
        lines.push('You have all items required to craft this item!');
        lines.push('Here\'s your crafting plan:');
    }

    lines.push('');
    lines.push(...steps);

    if (Object.keys(required).some(item => item.includes('oak')) && !targetItem.includes('oak')) {
        lines.push('Note: Any varient of wood can be used for this recipe.');
    }

    if (Object.keys(leftovers).length > 0) {
        lines.push('\nYou will have leftover:');
        Object.entries(leftovers).forEach(([item, count]) => 
            lines.push(`- ${count} ${item}`));
    }

    return lines.join('\n');
}
