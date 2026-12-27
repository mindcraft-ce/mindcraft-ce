// The edition seam's answers for Java Edition (see index.js).
//
// Java's game data numbers the states of all blocks in one run from 0, and each block type owns the
// numbers from its minStateId to its maxStateId. So a table with one entry per block state can be a typed
// array indexed by state number: the fastest lookup there is, which matters because sight asks one for
// every cell a ray crosses.
import blockFactory from 'prismarine-block';

/**
 * One small whole number (0 to 255) per block state, every entry 0 to start with. Sight keeps its yes/no
 * answers per state in these: "does this state block sight?", "could this state match the search?".
 */
class StateTable {
    constructor(size) {
        this.values = new Uint8Array(size);
    }

    /** The entry for a state. A number no block state has reads as 0. */
    get(stateId) {
        return this.values[stateId] ?? 0;
    }

    set(stateId, value) {
        if (stateId >= 0 && stateId < this.values.length) this.values[stateId] = value;
    }

    /** Sets the entry for every state of one block type. */
    setBlock(block, value) {
        this.values.fill(value, block.minStateId, block.maxStateId + 1);
    }
}

// The sound packets a Java server sends. Sounds played at a spot carry their position in eighths of a block;
// sounds attached to an entity come from wherever that entity is; an explosion's comes with the explosion.
const SOUND_AT_SPOT = ['sound_effect', 'named_sound_effect'];
const SOUND_OF_ENTITY = 'entity_sound_effect';
const SOUND_OF_EXPLOSION = 'explosion';

// The blocks that open a furnace window (see furnaceOf).
const FURNACE_KINDS = new Set(['furnace', 'blast_furnace', 'smoker']);

// The cauldrons (see cauldronOf): a block for each thing one can hold. Water and powder snow fill it in three
// steps (`level`); lava only ever fills it whole.
const CAULDRONS = new Map([['cauldron', null], ['water_cauldron', 'water'], ['lava_cauldron', 'lava'], ['powder_snow_cauldron', 'powder_snow']]);

/**
 * The name of the sound a packet carries, or null.
 *
 * mineflayer's own `soundEffectHeard` event can't be used for this: on 1.21 it looks each sound up one
 * place off in the sound list, so a cow's moo arrives named as an unrelated sound and its hurt cry as its
 * death cry. minecraft-data numbers its sound list from 0 in some versions and from 1 in others, while the
 * protocol always counts from 0, so the lookup goes by where the list starts.
 */
function soundNameOf(registry, packet) {
    if (typeof packet?.soundName === 'string') return packet.soundName;                 // older servers name it outright
    if (typeof packet?.sound?.data?.soundName === 'string') return packet.sound.data.soundName; // a sound given by name
    const id = packet?.sound ? packet.sound.soundId : packet?.soundId;                   // its place in the game's sound list
    const base = registry?.soundsArray?.[0]?.id ?? 0;
    return Number.isInteger(id) ? registry?.sounds?.[id + base]?.name ?? null : null;
}

/** Is this block a shelf? Every wood's shelf is named `<wood>_shelf`; a `shelf_mushroom` grows on trees. */
const isShelfBlock = name => typeof name === 'string' && name.endsWith('_shelf');

/**
 * A shelf's three slots from its block entity's items, each `{slot, name, count}` in the game's own
 * spelling: the slots in order, the item names without the `minecraft:` prefix, an empty slot null.
 */
function shelfSlots(items) {
    const slots = [null, null, null];
    for (const { slot, name, count } of items) {
        const at = Number(slot);
        const n = Number(count);
        if (!Number.isInteger(at) || at < 0 || at > 2 || typeof name !== 'string' || !(n > 0)) continue;
        const item = name.replace(/^minecraft:/, '');
        if (item && item !== 'air') slots[at] = { name: item, count: n };
    }
    return slots;
}

// The values a block property can take, as strings, in the order the state number counts them.
const valuesOf = property => property.values
    ?? (property.type === 'bool' ? ['true', 'false'] : Array.from({ length: property.num_values }, (_, i) => String(i)));

// Worked out once per game data: one more than the highest state number.
const tableSizes = new WeakMap();
function tableSize(registry) {
    let size = tableSizes.get(registry);
    if (size === undefined) {
        size = 0;
        for (const block of registry.blocksArray) size = Math.max(size, block.maxStateId + 1);
        tableSizes.set(registry, size);
    }
    return size;
}

const oldBlocks = new WeakMap(); // registry -> prismarine-block's Block for it
/**
 * The properties of a block state before Java 1.13, whose game data doesn't list them: a state was a block and a
 * number of its own meaning for each, which prismarine-block knows. Every value a string.
 */
function propsOfDataValue(registry, { name }, stateId) {
    if (!oldBlocks.has(registry)) oldBlocks.set(registry, blockFactory(registry));
    const props = Object.fromEntries(Object.entries(oldBlocks.get(registry).fromStateId(stateId, 0).getProperties()).map(([key, value]) => [key, String(value)]));
    // The server doesn't say how a stair turns its corner there, and prismarine-block gives them all the same one.
    return name.endsWith('_stairs') ? { ...props, shape: 'straight' } : props;
}

export const javaEdition = Object.freeze({
    name: 'java',

    /**
     * The state numbers of one block type, in the order game data lists per-state facts such as
     * collision shapes: the first number goes with the first entry.
     */
    stateIdsOf(block) {
        return Array.from({ length: block.maxStateId - block.minStateId + 1 }, (_, i) => block.minStateId + i);
    },

    /**
     * The block state at one cell of a chunk column, or null or undefined when the column doesn't hold
     * that cell. `pos` has x and z inside the column (0 to 15) and an absolute y.
     */
    readStateId(column, pos) {
        return column.getBlockStateId(pos);
    },

    /**
     * The state number for a block name with these properties: the block's default state with each
     * property given replaced. A property the block doesn't have, or a value it can't take, is ignored.
     * Null for a block name the game data doesn't know. A Java state number is the block's first number
     * plus an offset that packs one digit per property, the last property in the lowest place.
     */
    stateOfProps(registry, name, props) {
        const block = registry.blocksByName[name];
        if (!block) return null;
        const base = block.defaultState ?? block.minStateId;
        const states = block.states ?? [];
        if (!props || !states.length) return base;
        const digits = [];
        let rest = base - block.minStateId;
        for (let i = states.length - 1; i >= 0; i--) {
            digits[i] = rest % states[i].num_values;
            rest = Math.floor(rest / states[i].num_values);
        }
        let offset = 0;
        states.forEach((property, i) => {
            const wanted = props[property.name] === undefined ? -1 : valuesOf(property).indexOf(String(props[property.name]));
            offset = offset * property.num_values + (wanted >= 0 ? wanted : digits[i]);
        });
        return block.minStateId + offset;
    },

    /**
     * The named properties of a block state, every value a string, or null for a block with none
     * (src/agent/memory/block_state.js). A Java state number is the block's first number plus an offset
     * that packs one digit per property, the last property in the lowest place.
     */
    propsOfState(registry, stateId) {
        const block = registry.blocksByStateId[stateId];
        if (!block?.states?.length) return null;
        let rest = stateId - block.minStateId;
        const props = {};
        for (let i = block.states.length - 1; i >= 0; i--) {
            const property = block.states[i];
            props[property.name] = valuesOf(property)[rest % property.num_values];
            rest = Math.floor(rest / property.num_values);
        }
        return props;
    },

    /**
     * A block state for what draws the world with the game's block models: the block's name and its properties, every
     * value a string. An edition that names its blocks another way gives the Java block that looks like this one.
     *
     * @param {object} registry - the bot's game data
     * @param {number} stateId
     * @returns {{name: string, props: Object<string, string>}|null} null for a number no state has
     */
    drawnState(registry, stateId) {
        const block = registry.blocksByStateId[stateId];
        if (!block) return null;
        return { name: block.name, props: javaEdition.propsOfState(registry, stateId) ?? propsOfDataValue(registry, block, stateId) };
    },

    /** An empty table with one entry per block state of this game data (see StateTable). */
    stateTable(registry) {
        return new StateTable(tableSize(registry));
    },

    /**
     * Calls `hear(soundName, position)` for every sound the server sends the bot, with the sound's name as
     * Java writes it ("minecraft:entity.cow.ambient") and where it came from. Only listens: nothing is sent.
     * The server sends a sound only to players close enough to hear it, so this is what a player with
     * subtitles on would get.
     * @returns {() => void} stops listening
     */
    onSound(bot, hear) {
        const atSpot = packet => hear(soundNameOf(bot.registry, packet), { x: packet.x / 8, y: packet.y / 8, z: packet.z / 8 });
        const ofEntity = packet => hear(soundNameOf(bot.registry, packet), bot.entities?.[packet.entityId]?.position);
        // An explosion's sound comes inside the explosion packet, with no sound packet of its own, and its
        // position is the blast's middle: `center` since 1.21.9, and `x`, `y`, `z` on the packet itself
        // before that. A server old enough to put no sound in the packet sends one in a sound packet as
        // well, so that one is heard there instead. A packet that says not to play its sound makes none a
        // player could hear.
        const ofExplosion = packet => {
            const at = packet?.center ?? packet;
            if (!packet?.sound || packet.playSound === false || ![at.x, at.y, at.z].every(Number.isFinite)) return;
            hear(soundNameOf(bot.registry, packet), { x: at.x, y: at.y, z: at.z });
        };
        for (const name of SOUND_AT_SPOT) bot._client?.on?.(name, atSpot);
        bot._client?.on?.(SOUND_OF_ENTITY, ofEntity);
        bot._client?.on?.(SOUND_OF_EXPLOSION, ofExplosion);
        return () => {
            for (const name of SOUND_AT_SPOT) bot._client?.off?.(name, atSpot);
            bot._client?.off?.(SOUND_OF_ENTITY, ofEntity);
            bot._client?.off?.(SOUND_OF_EXPLOSION, ofExplosion);
        };
    },

    /**
     * What a chunk section can say about its blocks without reading them all, or null when there is no
     * section to ask. A scan uses it to skip sections that can hold nothing it wants.
     *
     * @param {object} column - a chunk column from the bot's world
     * @param {number} sy - the section's y (block y >> 4)
     * @param {number} minY - the world's lowest block y, where the column's first section starts
     * @returns {{empty:boolean, states:number[]|null}|null} `empty`: every cell is air. `states`: the block
     *   states the section may hold (its palette), or null when it holds too many kinds to list
     */
    sectionSummary(column, sy, minY) {
        const section = column.sections?.[sy - (minY >> 4)];
        if (!section) return null;
        const empty = section.solidBlockCount === 0;
        // A section that once held many kinds of block keeps no palette even after it has been emptied;
        // then it holds plain air (state 0) as far as a scan is concerned.
        const states = Array.isArray(section.palette) ? section.palette : empty ? [0] : null;
        return { empty, states };
    },

    /**
     * Where the other half of a two-block thing is, when the game keeps that outside the block's state.
     * Java keeps it in the state (a chest's `type`, a door's `half`), where world memory's kinds.js reads
     * it, so here there is never anything more to say.
     *
     * @param {{position: {x:number, y:number, z:number}, entity?: object}} block - a block the bot can see
     * @returns {{x:number, y:number, z:number}|null}
     */
    otherHalfOf(block) {
        return null;
    },

    /**
     * What a sign says: one string per side, the front first, each with its lines on separate rows. The
     * game keeps the text in the sign's block entity, whose shape differs by edition; Java's blocks read
     * their own (`getSignText`), so here that is only passed on.
     *
     * @param {object} block - a sign the bot can see
     * @returns {string[]} the sides' text; empty when the block has none
     */
    signSidesOf(block) {
        return block?.getSignText?.() ?? [];
    },

    /**
     * What a shelf shows, as a player in front of it sees: which way its front faces, whether it is
     * powered (a click on a powered shelf swaps the player's whole hotbar section, not one stack), and the
     * stack in each of its three slots, left to right as seen from in front. A shelf has no screen: its
     * items stand on its front for anyone to see, and the game sends them to every player in its block
     * entity (`Items`, slots 0 to 2), which mineflayer keeps on the block (`blockEntity`).
     *
     * @param {object} block - a block the bot can see, or one it remembers
     * @returns {{facing: string|null, powered: boolean, slots: ({name: string, count: number}|null)[]|null}|null}
     *   null for a block that is no shelf; `slots` null when its items aren't known (a remembered block,
     *   or one whose block entity hasn't come yet)
     */
    shelfOf(block) {
        if (!isShelfBlock(block?.name)) return null;
        let props = {};
        try { props = block.getProperties?.() ?? {}; } catch { /* a shape without properties: none known */ }
        const entity = block.blockEntity ?? null;
        const slots = entity ? shelfSlots((entity.Items ?? []).map(item => ({ slot: item.Slot, name: item.id, count: item.count }))) : null;
        return { facing: props.facing ?? null, powered: props.powered === true || props.powered === 'true', slots };
    },

    /**
     * Whether a block is a furnace (or a blast furnace or a smoker), and whether it is lit. A lit furnace
     * glows and smokes, so a player who can see it knows it is burning. Java says so with the block's `lit`
     * property.
     *
     * @param {object|null} block - a block, as the bot knows it
     * @returns {{kind: 'furnace'|'blast_furnace'|'smoker', lit: boolean}|null} null for anything else
     */
    furnaceOf(block) {
        if (!block || !FURNACE_KINDS.has(block.name)) return null;
        let lit;
        try { lit = block.getProperties?.()?.lit; } catch { lit = undefined; }
        return { kind: block.name, lit: lit === true || lit === 'true' };
    },

    /**
     * What a cauldron holds, and whether it is full: a bucket takes only a full one. Java has a block for
     * each liquid, and a `level` for water and powder snow; a lava cauldron is always full.
     * @param {object|null} block - a block, as the bot knows it
     * @returns {{liquid: 'water'|'lava'|'powder_snow'|null, full: boolean}|null} null for anything but a
     *   cauldron; `liquid` null for an empty one
     */
    cauldronOf(block) {
        if (!block || !CAULDRONS.has(block.name)) return null;
        const liquid = CAULDRONS.get(block.name);
        if (liquid === null) return { liquid: null, full: false };
        if (liquid === 'lava') return { liquid, full: true };
        let level;
        try { level = Number(block.getProperties?.()?.level); } catch { level = NaN; }
        return { liquid, full: level === 3 };
    },
});
