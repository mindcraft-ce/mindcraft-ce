// Fair-play policy: turns the `fair_play` settings into one frozen object every check reads.
//
// There is one master switch, `fair_play`:
//   "strict"  every rule at its fair value
//   "off"     stock Mindcraft behavior: nothing is filtered (the default, also when the setting is absent,
//             so fair play changes nothing for anyone who doesn't opt in)
//   "custom"  start from strict and loosen individual rules with `fair_play_custom`
// Each rule is checked in exactly one place. That is what makes the switches cheap: flipping
// `ores_through_walls` changes one category in the query provider (fair_queries.js) and nothing else.
//
// The rules about what the bot sees and hears are perception's (perception/rules.js, which says what each
// means): the policy holds them with fair play's own, and hands the whole to the perception it sees with.
import { SIGHT_RULES, sightRuleFault } from '../perception/rules.js';

export const STRICT_RULES = Object.freeze({
    // The rules of sight: sight, players_through_walls ('nametag', or true for known through walls, or
    // false), fov_degrees, sight_distance, entity_distance, hearing_radius
    ...SIGHT_RULES,
    // All around the bot: it has no way yet to turn and look round before a search gives up, and with a
    // player's screen it would know only what happens to be in front of it.
    fov_degrees: 360,
    ores_through_walls: false,
    containers_through_walls: false,
    stations_through_walls: false,
    mobs_through_walls: false,
});

export const OFF_RULES = Object.freeze({
    ...STRICT_RULES,
    sight: 'all',
    ores_through_walls: true,
    containers_through_walls: true,
    stations_through_walls: true,
    mobs_through_walls: true,
    players_through_walls: true,
    fov_degrees: 360,
});

function validate(rules) {
    for (const [key, value] of Object.entries(rules)) {
        if (!(key in STRICT_RULES)) throw new Error(`Unknown fair_play_custom rule: ${key}`);
        const expected = STRICT_RULES[key];
        if (key in SIGHT_RULES) {
            const fault = sightRuleFault(key, value);
            if (fault) throw new Error(`fair_play_custom.${key} ${fault}`);
        } else if (typeof value !== typeof expected) {
            throw new Error(`fair_play_custom.${key} must be a ${typeof expected}`);
        }
    }
}

/**
 * @param {object} settings - global settings merged with the profile (profile values win)
 * @returns {object} frozen policy: { mode, ...rules }
 */
export function resolvePolicy(settings = {}) {
    const mode = settings.fair_play ?? 'off';
    let rules;
    if (mode === 'strict') rules = STRICT_RULES;
    else if (mode === 'off') rules = OFF_RULES;
    else if (mode === 'custom') {
        const custom = settings.fair_play_custom ?? {};
        validate(custom);
        rules = { ...STRICT_RULES, ...custom };
    } else throw new Error(`fair_play must be "strict", "custom" or "off", not ${JSON.stringify(mode)}`);

    return Object.freeze({ mode, ...rules });
}

// ---- Block categories the through-walls switches loosen ----

const CONTAINERS = new Set(['chest', 'trapped_chest', 'ender_chest', 'barrel', 'hopper', 'dropper', 'dispenser',
    'furnace', 'blast_furnace', 'smoker', 'brewing_stand', 'crafter', 'chiseled_bookshelf', 'decorated_pot']);
const STATIONS = new Set(['crafting_table', 'anvil', 'chipped_anvil', 'damaged_anvil', 'enchanting_table',
    'smithing_table', 'stonecutter', 'grindstone', 'loom', 'cartography_table', 'fletching_table', 'lectern',
    'cauldron', 'composter', 'beacon', 'respawn_anchor', 'lodestone', 'bell', 'jukebox']);
// minecraft-data's entity `type` distinguishes living mobs from objects and projectiles. The
// mobs_through_walls switch must not make dropped items, arrows, boats or armor stands searchable too.
const MOBS = new Set(['ambient', 'animal', 'hostile', 'mob', 'passive']);

/** 'ore' | 'container' | 'station' | 'other', for deciding which through-walls switch applies. */
export function blockCategory(name) {
    if (!name) return 'other';
    if (name.endsWith('_ore') || name === 'ancient_debris') return 'ore';
    if (CONTAINERS.has(name) || name.endsWith('shulker_box')) return 'container';
    if (STATIONS.has(name) || name.endsWith('_bed') || (name.endsWith('_door') && name !== 'iron_door')) return 'station';
    return 'other';
}

/** True when the policy lets this block type be found through walls (no sight needed). */
export function allowsRawBlock(policy, name) {
    if (policy.sight === 'all') return true;
    switch (blockCategory(name)) {
        case 'ore': return policy.ores_through_walls === true;
        case 'container': return policy.containers_through_walls === true;
        case 'station': return policy.stations_through_walls === true;
        default: return false;
    }
}

/** True when any block category may skip the sight check, so the provider must also search raw. */
export function anyRawBlocks(policy) {
    return policy.sight === 'all' || policy.ores_through_walls === true
        || policy.containers_through_walls === true || policy.stations_through_walls === true;
}

/** True when the policy lets this entity be known through walls. Players under 'nametag' are perception's call. */
export function allowsRawEntity(policy, entity) {
    if (entity?.type === 'player') return policy.players_through_walls === true;
    return MOBS.has(entity?.type) && policy.mobs_through_walls === true;
}
