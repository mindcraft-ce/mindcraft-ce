import pf from 'mineflayer-pathfinder';
import Vec3 from 'vec3';
import * as mc from '../../utils/mcdata.js';
// Block and entity searches go through a swappable provider (raw by default); see world_queries.js.
import { worldQueries } from './world_queries.js';


export function getNearestFreeSpace(bot, size=1, distance=8) {
    /**
     * Get the nearest empty space with solid blocks beneath it of the given size.
     * @param {Bot} bot - The bot to get the nearest free space for.
     * @param {number} size - The (size x size) of the space to find, default 1.
     * @param {number} distance - The maximum distance to search, default 8.
     * @returns {Vec3} - The south west corner position of the nearest free space.
     * @example
     * let position = world.getNearestFreeSpace(bot, 1, 8);
     **/
    let empty_pos = worldQueries().findBlocks(bot, {
        matching: (block) => {
            return block && block.name == 'air';
        },
        maxDistance: distance,
        count: 1000
    });
    // The air the bot's own body is in isn't free: a block put there would go where the bot stands.
    const feet = bot.entity.position;
    const halfWidth = (bot.entity.width ?? 0.6) / 2;
    const height = bot.entity.height ?? 1.8;
    const bodyTakes = cell => cell.x + 1 > feet.x - halfWidth && cell.x < feet.x + halfWidth
        && cell.z + 1 > feet.z - halfWidth && cell.z < feet.z + halfWidth
        && cell.y + 1 > feet.y && cell.y < feet.y + height;
    for (let i = 0; i < empty_pos.length; i++) {
        let empty = true;
        for (let x = 0; x < size; x++) {
            for (let z = 0; z < size; z++) {
                let top = worldQueries().blockAt(bot, empty_pos[i].offset(x, 0, z));
                let bottom = worldQueries().blockAt(bot, empty_pos[i].offset(x, -1, z));
                if (!top || top.name !== 'air' || !bottom || bottom.drops.length == 0 || !bottom.diggable
                    || bodyTakes(empty_pos[i].offset(x, 0, z))) {
                    empty = false;
                    break;
                }
            }
            if (!empty) break;
        }
        if (empty) {
            return empty_pos[i];
        }
    }
}


export function getBlockAtPosition(bot, x=0, y=0, z=0) {
     /**
     * Get a block from the bot's relative position 
     * @param {Bot} bot - The bot to get the block for.
     * @param {number} x - The relative x offset to serach, default 0.
     * @param {number} y - The relative y offset to serach, default 0.
     * @param {number} y - The relative z offset to serach, default 0. 
     * @returns {Block} - The block there, or one named 'unknown' when the bot has no block for that spot
     *   (its chunk isn't loaded), since calling that 'air' would tell the model it is open space.
     * @example
     * let blockBelow = world.getBlockAtPosition(bot, 0, -1, 0);
     * let blockAbove = world.getBlockAtPosition(bot, 0, 2, 0); since minecraft position is at the feet
     **/
    let block = worldQueries().blockAt(bot, bot.entity.position.offset(x, y, z));
    if (!block) block = {name: 'unknown'};
       
    return block;
}


export function scanBlocks(bot, x1, y1, z1, x2, y2, z2) {
    /**
     * Describe every block inside a box as text. Gives a count of each block type, and for boxes of up to 2048 blocks a top-down map of every layer. Use it to check what was actually built.
     * @param {Bot} bot - The bot to scan with. Only loaded chunks near the bot can be read.
     * @param {number} x1 - The x coordinate of one corner of the box.
     * @param {number} y1 - The y coordinate of one corner of the box.
     * @param {number} z1 - The z coordinate of one corner of the box.
     * @param {number} x2 - The x coordinate of the opposite corner.
     * @param {number} y2 - The y coordinate of the opposite corner.
     * @param {number} z2 - The z coordinate of the opposite corner.
     * @returns {string} - The description of the region.
     * @example
     * let p = world.getPosition(bot);
     * log(bot, world.scanBlocks(bot, p.x - 3, p.y, p.z - 3, p.x + 3, p.y + 4, p.z + 3));
     **/
    const max_map_blocks = 2048;
    const symbols = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const [min_x, max_x] = [Math.floor(Math.min(x1, x2)), Math.floor(Math.max(x1, x2))];
    const [min_y, max_y] = [Math.floor(Math.min(y1, y2)), Math.floor(Math.max(y1, y2))];
    const [min_z, max_z] = [Math.floor(Math.min(z1, z2)), Math.floor(Math.max(z1, z2))];
    const volume = (max_x - min_x + 1) * (max_y - min_y + 1) * (max_z - min_z + 1);
    if (volume > 100000) {
        return `Region is too large to scan (${volume} blocks, the limit is 100000).`;
    }

    // the parts of a block's state that say how it was placed, shown in the map legend
    const shown_properties = ['facing', 'half', 'type', 'axis', 'hanging', 'part', 'face'];
    const withState = (block) => {
        const properties = block.getProperties?.() ?? {};
        const state = shown_properties.filter(p => properties[p] !== undefined).map(p => `${p}=${properties[p]}`).join(',');
        return state ? `${block.name}[${state}]` : block.name;
    };

    const counts = {};
    const state_counts = {};
    const layers = [];
    for (let y = min_y; y <= max_y; y++) {
        const rows = [];
        for (let z = min_z; z <= max_z; z++) {
            const row = [];
            for (let x = min_x; x <= max_x; x++) {
                const pos = new Vec3(x, y, z);
                const block = worldQueries().believedAt(bot, pos);
                const name = block ? block.name
                    : worldQueries().whyNoBlock(bot, pos) === 'unseen' ? 'unseen' : 'unloaded';
                const state = block ? withState(block) : name;
                counts[name] = (counts[name] || 0) + 1;
                state_counts[state] = (state_counts[state] || 0) + 1;
                row.push({ name, state });
            }
            rows.push(row);
        }
        layers.push(rows);
    }

    const sorted = (tally) => Object.keys(tally).filter(key => key !== 'air' && key !== 'unloaded' && key !== 'unseen').sort((a, b) => tally[b] - tally[a]);
    const names = sorted(counts);
    let res = `Blocks from (${min_x}, ${min_y}, ${min_z}) to (${max_x}, ${max_y}, ${max_z}):`;
    for (const name of names) res += `\n- ${name}: ${counts[name]}`;
    if (counts['air']) res += `\n- air: ${counts['air']}`;
    if (counts['unloaded']) res += `\n- unloaded (too far away to read): ${counts['unloaded']}`;
    if (counts['unseen']) res += `\n- unseen (not in view): ${counts['unseen']}`;
    if (names.length === 0 || volume > max_map_blocks || names.length > symbols.length) {
        if (names.length > 0) res += `\nNo map, the region is too ${volume > max_map_blocks ? 'large' : 'varied'}. Scan a smaller box for one.`;
        return res;
    }

    // one symbol per block state if there are enough symbols, otherwise one per block type
    const use_states = sorted(state_counts).length <= symbols.length;
    const keys = use_states ? sorted(state_counts) : names;
    const symbol_of = { air: '.', unloaded: '?', unseen: '~' };
    keys.forEach((key, i) => symbol_of[key] = symbols[i]);
    res += `\nMap legend: .=air${counts['unloaded'] ? ' ?=unloaded' : ''}${counts['unseen'] ? ' ~=unseen' : ''} ` + keys.map(key => `${symbol_of[key]}=${key}`).join(' ');
    res += `\nEach layer is seen from above. Columns are x=${min_x} to ${max_x} (west to east), rows are z=${min_z} to ${max_z} (north to south).`;
    let prev_map = null;
    let prev_y = null;
    for (let i = 0; i < layers.length; i++) {
        const y = min_y + i;
        const map = layers[i].map(row => row.map(cell => symbol_of[use_states ? cell.state : cell.name]).join('')).join('\n');
        if (/^[.\n]*$/.test(map)) res += `\ny=${y}: all air`;
        else if (map === prev_map) res += `\ny=${y}: same as y=${prev_y}`;
        else {
            res += `\ny=${y}:\n${map}`;
            prev_map = map;
            prev_y = y;
        }
    }
    return res;
}


export function getSurroundingBlocks(bot) {
    /**
     * Get the surrounding blocks from the bot's environment.
     * @param {Bot} bot - The bot to get the block for.
     * @returns {string[]} - A list of block results as strings.
     * @example
     **/
    // Create a list of block position results that can be unpacked.
    let res = [];
    res.push(`Block Below: ${getBlockAtPosition(bot, 0, -1, 0).name}`);
    res.push(`Block at Legs: ${getBlockAtPosition(bot, 0, 0, 0).name}`);
    res.push(`Block at Head: ${getBlockAtPosition(bot, 0, 1, 0).name}`);

    return res;
}


export function getFirstBlockAboveHead(bot, ignore_types=null, distance=32) {
     /**
     * Searches a column from the bot's position for the first solid block above its head
     * @param {Bot} bot - The bot to get the block for.
     * @param {string[]} ignore_types - The names of the blocks to ignore.
     * @param {number} distance - The maximum distance to search, default 32.
     * @returns {string} - The first block above the head, 'none', or an incomplete scan result.
     * @example
     * let firstBlockAboveHead = world.getFirstBlockAboveHead(bot, null, 32);
     **/
    // if ignore_types is not a list, make it a list.
    let ignore_blocks = []; 
    if (ignore_types === null) ignore_blocks = ['air', 'cave_air'];
    else {
        if (!Array.isArray(ignore_types))
            ignore_types = [ignore_types];
        for(let ignore_type of ignore_types) {
            if (mc.getBlockId(ignore_type)) ignore_blocks.push(ignore_type);
        }
    }
    // The block above, stops when it finds a solid block .
    let block_above = {name: 'air'};
    let height = 0;
    for (let i = 0; i < distance; i++) {
        const block = worldQueries().blockAt(bot, bot.entity.position.offset(0, i+2, 0));
        if (!block) return 'unknown (incomplete scan)';
        // Ignore and continue
        if (ignore_blocks.includes(block.name)) continue;
        // Defaults to any block
        block_above = block;
        height = i;
        break;
    }

    if (ignore_blocks.includes(block_above.name)) return 'none';
    
    return `${block_above.name} (${height} blocks up)`;
}


export function getNearestBlocks(bot, block_types=null, distance=8, count=10000) {
    /**
     * Get a list of the nearest blocks of the given types.
     * @param {Bot} bot - The bot to get the nearest block for.
     * @param {string[]} block_types - The names of the blocks to search for.
     * @param {number} distance - The maximum distance to search, default 16.
     * @param {number} count - The maximum number of blocks to find, default 10000.
     * @returns {Block[]} - The nearest blocks of the given type.
     * @example
     * let woodBlocks = world.getNearestBlocks(bot, ['oak_log', 'birch_log'], 16, 1);
     **/
    // if blocktypes is not a list, make it a list
    let block_ids = [];
    if (block_types === null) {
        block_ids = mc.getAllBlockIds(['air']);
    }
    else {
        if (!Array.isArray(block_types))
            block_types = [block_types];
        // A name the game doesn't know is skipped, so a list can name blocks that only some versions have.
        // When none of the names is known, the search could never find anything: say which names those
        // were instead, so a misspelled block reads as one rather than as a block that isn't nearby.
        const unknown = [];
        for(let block_type of block_types) {
            const id = mc.getBlockId(block_type);
            if (id === null) unknown.push(block_type);
            else block_ids.push(id);
        }
        if (block_ids.length === 0) {
            if (unknown.length === 0) return [];
            throw new Error(`Unknown block name${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}. Use the block's own name, such as "oak_log".`);
        }
    }
    return getNearestBlocksWhere(bot, block_ids, distance, count);  
}

// Bound a block search so a caller cannot ask for an unbounded scan that stalls the
// bot: at most 128 blocks out and 4000 results, and non-numeric arguments fall back
// to the defaults rather than reaching findBlocks as NaN.
const MAX_BLOCK_SEARCH_DISTANCE = 128;
const MAX_BLOCK_SEARCH_COUNT = 4000;

export function getNearestBlocksWhere(bot, predicate, distance=8, count=10000) {
    /**
     * Get a list of the nearest blocks that satisfy the given predicate.
     * @param {Bot} bot - The bot to get the nearest blocks for.
     * @param {function} predicate - The predicate to filter the blocks.
     * @param {number} distance - The maximum distance to search, default 16.
     * @param {number} count - The maximum number of blocks to find, default 10000.
     * @returns {Block[]} - The nearest blocks that satisfy the given predicate.
     * @example
     * let waterBlocks = world.getNearestBlocksWhere(bot, block => block.name === 'water', 16, 10);
     **/
    const requestedDistance = Number(distance);
    const requestedCount = Number(count);
    distance = Number.isFinite(requestedDistance)
        ? Math.min(Math.max(requestedDistance, 1), MAX_BLOCK_SEARCH_DISTANCE)
        : 8;
    count = Number.isFinite(requestedCount)
        ? Math.min(Math.max(Math.floor(requestedCount), 1), MAX_BLOCK_SEARCH_COUNT)
        : MAX_BLOCK_SEARCH_COUNT;
    let positions = worldQueries().findBlocks(bot, {matching: predicate, maxDistance: distance, count});
    // A position can come back without a readable block (it changed, or its chunk unloaded); drop it
    // rather than hand callers a null.
    let blocks = positions.map(position => worldQueries().blockAt(bot, position)).filter(Boolean);
    return blocks;
}


export function getNearestBlock(bot, block_type, distance=16) {
     /**
     * Get the nearest block of the given type.
     * @param {Bot} bot - The bot to get the nearest block for.
     * @param {string} block_type - The name of the block to search for.
     * @param {number} distance - The maximum distance to search, default 16.
     * @returns {Block} - The nearest block of the given type.
     * @example
     * let coalBlock = world.getNearestBlock(bot, 'coal_ore', 16);
     **/
    let blocks = getNearestBlocks(bot, block_type, distance, 1);
    if (blocks.length > 0) {
        return blocks[0];
    }
    return null;
}


export function getNearbyEntities(bot, maxDistance=16) {
    let entities = [];
    for (const entity of worldQueries().entities(bot)) {
        const distance = entity.position.distanceTo(bot.entity.position);
        if (distance > maxDistance) continue;
        entities.push({ entity: entity, distance: distance });
    }
    entities.sort((a, b) => a.distance - b.distance);
    let res = [];
    for (let i = 0; i < entities.length; i++) {
        res.push(entities[i].entity);
    }
    return res;
}

export function getNearestEntityWhere(bot, predicate, maxDistance=16) {
    return worldQueries().nearestEntity(bot, entity => predicate(entity) && bot.entity.position.distanceTo(entity.position) < maxDistance);
}


/** Look up a player's server-list entry, preferring an exact name match. */
export function getPlayerEntry(bot, username, { visibleOnly = false } = {}) {
    const players = Object.entries(bot.players ?? {}).filter(([, player]) => !visibleOnly || player.entity);
    const lower = String(username).toLowerCase();
    const nameOf = ([key, player]) => player.username ?? key;
    const match = players.find(entry => nameOf(entry) === username)
        ?? players.find(entry => nameOf(entry).toLowerCase() === lower);
    return match?.[1] ?? null;
}

export function getPlayerEntity(bot, username) {
    /**
     * Get a player's entity by name, if that player is near enough for the bot to know where they are.
     * @param {Bot} bot - The bot to look for the player with.
     * @param {string} username - The player's name.
     * @returns {Entity|null} - The player's entity, or null if they are not nearby or not online.
     * @example
     * let player = world.getPlayerEntity(bot, 'Steve');
     **/
    // Asked of the entities the bot knows about, so a provider that answers from sight decides who is near.
    // The name as written is looked for first, and then the same name in any case.
    const players = worldQueries().entities(bot).filter(entity => entity.type === 'player');
    const lower = String(username).toLowerCase();
    return players.find(entity => entity.username === username)
        ?? players.find(entity => entity.username?.toLowerCase() === lower) ?? null;
}


export function getNearbyPlayers(bot, maxDistance) {
    if (maxDistance == null) maxDistance = 16;
    let players = [];
    for (const entity of worldQueries().entities(bot)) {
        const distance = entity.position.distanceTo(bot.entity.position);
        if (distance > maxDistance) continue;
        if (entity.type == 'player' && entity.username != bot.username) {
            players.push({ entity: entity, distance: distance });
        } 
    }
    players.sort((a, b) => a.distance - b.distance);
    let res = [];
    for (let i = 0; i < players.length; i++) {
        res.push(players[i].entity);
    }
    return res;
}

// Helper function to get villager profession from metadata
export function getVillagerProfession(entity) {
    // Villager profession mapping based on metadata
    const professions = {
        0: 'Unemployed',
        1: 'Armorer',
        2: 'Butcher', 
        3: 'Cartographer',
        4: 'Cleric',
        5: 'Farmer',
        6: 'Fisherman',
        7: 'Fletcher',
        8: 'Leatherworker',
        9: 'Librarian',
        10: 'Mason',
        11: 'Nitwit',
        12: 'Shepherd',
        13: 'Toolsmith',
        14: 'Weaponsmith'
    };
    
    // The job and level are kept together, in entry 18 of the metadata up to Minecraft 1.21 and in 19
    // from 26.1, which added an entry before it. So look for the entry shaped like villager data.
    const villagerData = Object.values(entity.metadata || {})
        .find(value => value && typeof value === 'object' && value.villagerProfession !== undefined);
    // It is never a bare number: from 26.1 entry 18 is a count that runs down while a villager shakes its
    // head, so it is not read as a job.
    if (villagerData) {
        const professionId = villagerData.villagerProfession;
        const level = villagerData.level || 1;
        const professionName = professions[professionId] || 'Unknown';
        return `${professionName} L${level}`;
    }

    // A server sends only the entries that differ from what a new mob starts with, and a villager starts
    // with no job, as a novice. So a grown villager the server sent no job for has none.
    if (entity.metadata && entity.metadata[16] !== true) { // Not a baby
        return 'Unemployed L1';
    }
    
    return 'Unknown';
}


export function getInventoryCounts(bot) {
    /**
     * Get an object representing the bot's inventory.
     * @param {Bot} bot - The bot to get the inventory for.
     * @returns {object} - An object with item names as keys and counts as values.
     * @example
     * let inventory = world.getInventoryCounts(bot);
     * let oakLogCount = inventory['oak_log'];
     * let hasWoodenPickaxe = inventory['wooden_pickaxe'] > 0;
     **/
    let inventory = {};
    for (let index = 0; index < bot.inventory.slots.length; index++) {
        // Slots 5 to 8 are the armor the bot wears, which !inventory lists apart. It isn't carried.
        if (index >= 5 && index <= 8) continue;
        const slot = bot.inventory.slots[index];
        if (slot != null && slot.name) {
            if (inventory[slot.name] == null) {
                inventory[slot.name] = 0;
            }
            inventory[slot.name] += slot.count;
        }
    }
    return inventory;
}


export function getCraftableItems(bot) {
    /**
     * Get a list of all items that can be crafted with the bot's current inventory.
     * @param {Bot} bot - The bot to get the craftable items for.
     * @returns {string[]} - A list of all items that can be crafted.
     * @example
     * let craftableItems = world.getCraftableItems(bot);
     **/
    let table = getNearestBlock(bot, 'crafting_table');
    if (!table) {
        for (const item of bot.inventory.items()) {
            if (item != null && item.name === 'crafting_table') {
                table = item;
                break;
            }
        }
    }
    let res = [];
    for (const item of mc.getAllItems()) {
        let recipes = bot.recipesFor(item.id, null, 1, table);
        if (recipes.length > 0)
            res.push(item.name);
    }
    return res;
}


export function getPosition(bot) {
    /**
     * Get your position in the world (Note that y is vertical).
     * @param {Bot} bot - The bot to get the position for.
     * @returns {Vec3} - An object with x, y, and x attributes representing the position of the bot.
     * @example
     * let position = world.getPosition(bot);
     * let x = position.x;
     **/
    return bot.entity.position;
}


export function isChunkLoaded(bot, x, z) {
    /**
     * Whether the bot has the chunk column holding block coordinates (x, z) loaded.
     * @param {Bot} bot - The bot to ask.
     * @param {number} x - The block x coordinate.
     * @param {number} z - The block z coordinate.
     * @returns {boolean} - True when that column is loaded.
     * @example
     * let loaded = world.isChunkLoaded(bot, 100, -250);
     **/
    return Boolean(bot.world?.getColumn?.(Math.floor(x) >> 4, Math.floor(z) >> 4));
}


export function getNearbyEntityTypes(bot) {
    /**
     * Get a list of all nearby mob types.
     * @param {Bot} bot - The bot to get nearby mobs for.
     * @returns {string[]} - A list of all nearby mobs.
     * @example
     * let mobs = world.getNearbyEntityTypes(bot);
     **/
    let mobs = getNearbyEntities(bot, 16);
    let found = [];
    for (let i = 0; i < mobs.length; i++) {
        if (!found.includes(mobs[i].name)) {
            found.push(mobs[i].name);
        }
    }
    return found;
}

export function isEntityType(name) {
    /**
     * Check if a given name is a valid entity type.
     * @param {string} name - The name of the entity type to check.
     * @returns {boolean} - True if the name is a valid entity type, false otherwise.
     */
    return mc.getEntityId(name) !== null;
}

export function getNearbyPlayerNames(bot) {
    /**
     * Get a list of all nearby player names.
     * @param {Bot} bot - The bot to get nearby players for.
     * @returns {string[]} - A list of all nearby players.
     * @example
     * let players = world.getNearbyPlayerNames(bot);
     **/
    let players = getNearbyPlayers(bot, 64);
    let found = [];
    for (let i = 0; i < players.length; i++) {
        if (!found.includes(players[i].username) && players[i].username != bot.username) {
            found.push(players[i].username);
        }
    }
    return found;
}


export function getNearbyBlockTypes(bot, distance=16) {
    /**
     * Get a list of all nearby block names.
     * @param {Bot} bot - The bot to get nearby blocks for.
     * @param {number} distance - The maximum distance to search, default 16.
     * @returns {string[]} - A list of all nearby blocks.
     * @example
     * let blocks = world.getNearbyBlockTypes(bot);
     **/
    let blocks = getNearestBlocks(bot, null, distance);
    let found = [];
    for (let i = 0; i < blocks.length; i++) {
        if (!found.includes(blocks[i].name)) {
            found.push(blocks[i].name);
        }
    }
    return found;
}

export async function isClearPath(bot, target) {
    /**
     * Check if there is a path to the target that requires no digging or placing blocks.
     * @param {Bot} bot - The bot to get the path for.
     * @param {Entity} target - The target to path to.
     * @returns {boolean} - True if there is a clear path, false otherwise.
     */
    let movements = new pf.Movements(bot);
    movements.canDig = false;
    movements.scafoldingBlocks = [];
    movements.allow1by1towers = false;
    movements.canOpenDoors = false;
    let goal = new pf.goals.GoalNear(target.position.x, target.position.y, target.position.z, 1);
    // getPathTo(movements, goal, timeout) runs only the first slice of the search: the pathfinder stops after
    // bot.pathfinder.tickTimeout (40 ms) and says "partial", expecting to be called again. A way that took
    // longer than that to find came back as no clear path, though the search was given 100 ms, and a reflex
    // that needs one (fleeing a monster) was passed over for the next. So the search goes on slice by slice
    // until it succeeds, fails or runs out of its time, letting the game run in between.
    movements.updateLavaAvoidance?.(); // as getPathTo does before it searches
    let path = null;
    for (const { result } of bot.pathfinder.getPathFromTo(movements, bot.entity.position, goal, { timeout: 100 })) {
        path = result;
        if (result.status !== 'partial') break;
        await new Promise(resolve => setImmediate(resolve));
    }
    return path?.status === 'success';
}

export async function isEasyPath(bot, target, max_drop = 1) {
    /**
     * Check if there is a way to the target that is a short walk, and one the bot could walk back: no digging
     * or placing, no door, no jump over a gap, no drop of more than max_drop, nothing climbed or dropped straight
     * down (a ladder, a vine, a hole), and not much longer than the straight line. This is the test for going to
     * an enemy: by any other way the bot arrives among them with no way out, and they can come to it instead.
     * @param {Bot} bot - The bot to get the path for.
     * @param {Entity} target - The target to path to.
     * @param {number} max_drop - The furthest drop a step of the way may have. Defaults to 1.
     * @returns {boolean} - True if there is such a way, false otherwise.
     */
    const movements = new pf.Movements(bot);
    movements.canDig = false;
    movements.scafoldingBlocks = [];
    movements.allow1by1towers = false;
    movements.canOpenDoors = false;
    movements.allowParkour = false;
    movements.maxDropDown = max_drop;
    const goal = new pf.goals.GoalNear(target.position.x, target.position.y, target.position.z, 1);
    let path = null;
    movements.updateLavaAvoidance?.();
    if (typeof bot.pathfinder.getPathFromTo === 'function') {
        // The pathfinder thinks in slices; a search that needs more than one tick must be carried on until it ends.
        for (const { result } of bot.pathfinder.getPathFromTo(movements, bot.entity.position, goal, { timeout: 100 })) {
            path = result;
            if (result.status !== 'partial') break;
            await new Promise(resolve => setImmediate(resolve));
        }
    } else {
        path = await bot.pathfinder.getPathTo(movements, goal, 100);
    }
    if (path?.status !== 'success') return false;
    const nodes = path.path ?? [];
    const straight = bot.entity.position.distanceTo(target.position);
    if (nodes.length > straight * 1.5 + 6) return false;
    let last = bot.entity.position.floored();
    for (const node of nodes) {
        const dy = node.y - last.y;
        if (dy !== 0 && Math.floor(node.x) === Math.floor(last.x) && Math.floor(node.z) === Math.floor(last.z)) return false;
        if (dy < -max_drop) return false;
        last = node;
    }
    return true;
}

export function shouldPlaceTorch(bot) {
    if (!bot.modes.isOn('torch_placing') || bot.interrupt_code) return false;
    const pos = getPosition(bot);
    // a spot where placing has already failed is not tried again (skills.placeTorchHere)
    if (bot.torch_failed?.has(`${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`)) return false;
    // TODO: check light level instead of nearby torches, block.light is broken
    // One search for a torch on the ground or on a wall.
    let nearest_torch = getNearestBlock(bot, ['torch', 'wall_torch'], 6);
    if (!nearest_torch) {
        const block = worldQueries().blockAt(bot, pos);
        let has_torch = bot.inventory.findInventoryItem('torch');
        return has_torch && block?.name === 'air';
    }
    return false;
}

export function getBiomeName(bot) {
    /**
     * Get the name of the biome the bot is in.
     * @param {Bot} bot - The bot to get the biome for.
     * @returns {string} - The name of the biome.
     * @example
     * let biome = world.getBiomeName(bot);
     **/
    const biomeId = bot.world.getBiome(bot.entity.position);
    // The game data may have no entry for this biome (a server newer than the data, for one). The bot's
    // status is built from this on every prompt, so an error here stops it from answering at all.
    return mc.getAllBiomes()[biomeId]?.name ?? 'unknown';
}
