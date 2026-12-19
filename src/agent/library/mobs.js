// Which mobs the bot hunts, and which it fights: a hostile one always, a neutral one only once it has turned on
// the bot. That takes remembering what each has done, which is kept here for the life of the process (one bot).
import minecraftData from 'minecraft-data';
import settings from '../../../settings.js';

let watched_bot = null; // the bot watchAggro was given: its game data names the metadata fields
let configured_data; // the game data of the configured version, for before there is a bot

function gameData() {
    if (watched_bot?.registry) return watched_bot.registry;
    if (configured_data === undefined) {
        try { configured_data = minecraftData(settings.minecraft_version) ?? null; } catch (err) { configured_data = null; }
    }
    return configured_data;
}

// Where each field sits in game data from before 1.19.4, which names none: the places they have had since 1.17.
const OLD_PLACES = { living_entity_flags: 8, health: 9, mob_flags: 15, swell_dir: 16, flags: 16, baby: 16 };

/**
 * A field of an entity's metadata, by the name the game data gives it ('baby', 'mob_flags', 'swell_dir'), or
 * undefined. mineflayer keeps metadata as a list by index, and the index of a field moves when a game version
 * adds fields before it; the name does not. Game data before 1.19.4 names no fields, so there the field is read
 * at its old place.
 */
export function metadataField(entity, name) {
    const keys = gameData()?.entitiesByName?.[entity?.name]?.metadataKeys;
    if (!keys) {
        const index = name === 'baby' && entity?.name === 'piglin' ? 17 : OLD_PLACES[name];
        return index === undefined ? undefined : entity?.metadata?.[index];
    }
    const index = keys.indexOf(name);
    return index < 0 ? undefined : entity.metadata?.[index];
}

export function isHuntable(mob) {
    if (!mob || !mob.name) return false;
    const animals = ['chicken', 'cow', 'llama', 'mooshroom', 'pig', 'rabbit', 'sheep'];
    return animals.includes(mob.name.toLowerCase()) && !metadataField(mob, 'baby');
}

/** A creeper that has begun to swell: it blows up in a second and a half. */
export function isLitCreeper(mob) {
    return mob?.name === 'creeper' && (metadataField(mob, 'swell_dir') ?? -1) > 0;
}

// ---- neutral mobs ----
// A neutral mob is no enemy until this bot has given it cause: a zombified piglin that is struck brings its whole
// group, a wolf bites back, a piglin attacks a bot with no gold on. Striking one that is calm is how most bots
// died in the nether, and striking one that is busy with something else (a tame wolf fighting a skeleton, a
// zombified piglin chasing another player) starts a fight that was never the bot's. What the server tells the
// client:
//   - who hurt whom ("entityHurt" with its source, on 1.20 and later): exact. A mob that hurt the bot, and a mob
//     the bot hurt, have turned on the bot
//   - the "aggressive" bit of a mob's flags: on while it goes at its target, off again between its swings
//   - never whom a mob is after
// So a neutral mob counts as the bot's enemy when it hurt the bot, when the bot hit it or set out to fight it, or
// when it turned aggressive soon after the bot hit one of its kind: the group a struck zombified piglin or bee
// calls in. Angry at anything else, it is left alone.
const NEUTRAL = new Set(['zombified_piglin', 'enderman', 'piglin', 'wolf', 'bee', 'polar_bear', 'llama', 'trader_llama', 'panda', 'dolphin', 'goat']);
const angry_until = new Map(); // entity id -> the time until which it counts as after the bot
const kind_angered_until = new Map(); // mob name -> the time until which that kind's angry ones count as after the bot
let wearing_gold = false; // piglins leave a bot with gold on alone

/**
 * Marks a mob as after the bot for a while: it hurt the bot, the bot hit it, or the bot set out to fight it. A
 * passive mob is never marked: hitting a cow does not make it fight back.
 */
export function noteAggro(entity, ms = 45000) {
    if (entity?.id === undefined || isHarmless(entity)) return;
    angry_until.set(entity.id, Math.max(angry_until.get(entity.id) ?? 0, Date.now() + ms));
}

function provoked(mob) {
    return (angry_until.get(mob.id) ?? 0) > Date.now();
}

/** True for a mob that only fights when provoked. A piglin is one for a bot that wears gold. */
export function isNeutral(mob) {
    if (!mob || !NEUTRAL.has(mob.name)) return false;
    return mob.name !== 'piglin' || wearing_gold;
}

/** Keeps track of which mobs have turned on the bot. Called once, right after initBot. */
export function watchAggro(bot) {
    watched_bot = bot;
    bot.on?.('entityHurt', (entity, source) => {
        if (!source || !entity) return;
        if (entity === bot.entity && source !== bot.entity && source.type !== 'player') noteAggro(source);
        else if (source === bot.entity && entity !== bot.entity && entity.type !== 'player') {
            noteAggro(entity);
            if (NEUTRAL.has(entity.name)) kind_angered_until.set(entity.name, Date.now() + 30000);
        }
    });
    bot.on?.('entityUpdate', (entity) => {
        if (!NEUTRAL.has(entity?.name) || (kind_angered_until.get(entity.name) ?? 0) <= Date.now()) return;
        if ((Number(metadataField(entity, 'mob_flags') ?? 0) & 4) !== 0) noteAggro(entity, 15000);
    });
    bot.on?.('entityGone', (entity) => angry_until.delete(entity?.id));
    const gold = setInterval(() => {
        const slots = bot.inventory?.slots;
        wearing_gold = !!slots && [5, 6, 7, 8].some(slot => slots[slot]?.name?.startsWith('golden_'));
    }, 2000);
    gold.unref?.();
    bot.once?.('end', () => clearInterval(gold));
}

// The mobs and players seen to die, by id, with when: the server tells of a death (mineflayer's entityDead) a
// moment before it takes the body away. A record is kept a minute, long enough for a fight to read it after the
// body is gone.
const died_at = new Map();
const DEATH_KEPT_MS = 60000;

/** Keeps track of which entities have died, for hasDied. Called once, right after initBot. */
export function watchDeaths(bot) {
    bot.on?.('entityDead', (entity) => {
        if (entity?.id === undefined) return;
        const now = Date.now();
        for (const [id, at] of died_at) if (now - at >= DEATH_KEPT_MS) died_at.delete(id);
        died_at.set(entity.id, now);
    });
}

/**
 * True for an entity that has died: the server told of its death, or its health is at nothing (a mob is dead at
 * the blow that takes it there, and the server takes it away a second later, when it has fallen over). Not for
 * one the server just took away: a mob that despawns or goes out of the bot's tracking range is gone, not dead.
 */
export function hasDied(entity) {
    if (entity?.id === undefined) return false;
    const at = died_at.get(entity.id);
    if (at !== undefined && Date.now() - at < DEATH_KEPT_MS) return true;
    const health = entity.type === 'player' ? null : metadataField(entity, 'health');
    return typeof health === 'number' && health <= 0;
}

/**
 * True for a mob that can do the bot no harm whatever is done to it: the animals that run when hit, and the
 * like. Not the neutral ones (a wolf, a bee, a llama).
 */
const HARMLESS_TYPES = new Set(['animal', 'passive', 'water_creature', 'ambient']);
const HARMFUL_ANIMALS = new Set(['hoglin', 'pufferfish']);
export function isHarmless(mob) {
    if (!mob || !mob.name || mob.type === 'player') return false;
    if (NEUTRAL.has(mob.name) || HARMFUL_ANIMALS.has(mob.name)) return false;
    return HARMLESS_TYPES.has(mob.type);
}

/** A baby piglin: it plays, takes gold and never fights. */
export function isBabyPiglin(mob) {
    return mob?.name === 'piglin' && metadataField(mob, 'baby') === true;
}

// Mobs the game data types as "mob" or "hostile" that never attack a player who leaves them alone: the
// golems, the allay, fish and tadpoles. Kept from Mindcraft-CE's rules so calm mobs stay calm.
const NOT_HOSTILE = new Set(['iron_golem', 'snow_golem', 'copper_golem', 'allay',
    'cod', 'salmon', 'pufferfish', 'tropical_fish', 'tadpole']);

/**
 * True for a mob the bot treats as an enemy: one that attacks on sight, or one that has turned on this bot (see
 * watchAggro). A passive mob never is, whatever was done to it.
 */
export function isHostile(mob) {
    if (!mob || !mob.name || mob.type === 'player') return false;
    if (isBabyPiglin(mob) || isHarmless(mob)) return false; // they do no harm, whatever was done to them
    // whatever has turned on the bot is an enemy, a wolf, a llama or a hoglin too. not a golem: that fight is not won
    if (provoked(mob) && mob.name !== 'iron_golem') return true;
    if (NOT_HOSTILE.has(mob.name) || isNeutral(mob)) return false;
    return mob.type === 'mob' || mob.type === 'hostile';
}
