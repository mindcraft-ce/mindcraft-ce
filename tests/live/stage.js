// The stage a live scene script runs on: a throwaway server with a fresh flat world, its console, and the
// things a scene builds or asks that the editions of the game write differently. A script writes its scenes
// once, against the stage, and runs on any edition the stage has:
//   node tests/live/<script>.js [--edition=java]
// MC_TEST_EDITION names the edition when the flag is left out, Java if neither does. Today the stage has Java
// Edition (STAGES). A stage for another edition gives the same methods, written for its own console, and every
// script written on the stage runs there unchanged.
//
// The world is flat: grass on two blocks of dirt on bedrock, the grass's top at one height everywhere, so a
// player stands at GROUND_Y. A scene is written in the world's own coordinates on that ground, and built with
// console lines every edition reads the same way (`fill`, `setblock`, `tp`, `give`, `clear`); what the
// editions read differently goes through the stage (`block` for a block with states, `keepLoaded`,
// `freezeDay`, `door`, `blast` and the rest), so the script never names an edition itself.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { vanillaFixture, delay, waitFor } from './vanilla_fixture.js';
import { GAME_VERSION } from '../helpers/game_version.js';

export { delay, waitFor, GAME_VERSION };

const option = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);

/** The edition this run is for: `--edition=`, else MC_TEST_EDITION, else Java. */
export const EDITION = (option('edition') ?? process.env.MC_TEST_EDITION ?? 'java').toLowerCase();

/** The height a player's feet are at on the flat world's grass. */
export const GROUND_Y = -60;

/**
 * Starts the script's server and says how to join it and build on it.
 * @param {object} [options]
 * @param {number} [options.port] - the port the server listens on
 * @returns {Promise<object>} the stage: `edition`; `nether`, what the console calls that dimension; `settings`, to lay over the repo's own before a bot is made;
 *   `cmd(line)`, which types a line into the server's console and gives the server a moment; `join(bot)`;
 *   `block(name, states)`; `keepLoaded`, `letGo`, `clearEntities`, `freezeDay`, `noSpawning`, `noRandomTicks`,
 *   `summonStill`, `summon`, `door`, `bed`, `sign`, `doubleChest`, `putInSlot`, `contents`, `blast`, `isBlock`, `isThere`, `fillsFit` and `stop`
 */
export async function openStage({ port = 55950 } = {}) {
    const stage = STAGES[EDITION];
    if (!stage) throw new Error(`stage.js has no stage for "${EDITION}" yet: it has ${Object.keys(STAGES).join(', ')}`);
    return await stage(port);
}

// A block with its states, as a Java console reads it: `name[state=value,...]`.
const javaBlock = (name, states = {}) => {
    const list = Object.entries(states).map(([state, value]) => `${state}=${value}`).join(',');
    return list ? `${name}[${list}]` : name;
};

// The items in a list as a Java console prints one, `[{Slot: 0b, id: "minecraft:sand", count: 3}, ...]`, one string
// each. An item can hold braces of its own, so they are counted.
const printedItems = text => {
    const out = [];
    let depth = 0, start = -1;
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '{' && depth++ === 0) start = i;
        else if (text[i] === '}' && --depth === 0) out.push(text.slice(start, i + 1));
    }
    return out;
};

async function javaStage(port) {
    const server = await vanillaFixture(port);
    const cmd = server.command;
    // Newer servers call their game rules by other names than older ones. A server refuses the name it doesn't know.
    const rule = async (name, before, value) => { for (const each of [name, before]) await cmd(`gamerule ${each} ${value}`); };
    return {
        edition: 'java',
        nether: 'minecraft:the_nether',
        settings: { host: '127.0.0.1', port, minecraft_version: GAME_VERSION, auth: 'offline' },
        cmd,
        /** A block with states, written for this edition's console: `block('ladder', { facing: 'west' })`. */
        block: javaBlock,
        /** Waits for a bot made with these settings to be in the world. */
        async join(bot) {
            await Promise.race([once(bot, 'spawn'), delay(30000).then(() => { throw new Error('No spawn within 30 s'); })]);
        },
        /**
         * Has the server keep a box of the world loaded with no player near, so the console can build there
         * while the bot is somewhere it can't watch from. One box at a time: the next call lets the last go.
         */
        async keepLoaded(x0, z0, x1, z1) {
            await cmd('forceload remove all');
            await cmd(`forceload add ${x0} ${z0} ${x1} ${z1}`);
            await delay(2000);
        },
        async letGo() { await cmd('forceload remove all'); },
        /** Removes everything that isn't a player: dropped items, mobs. */
        async clearEntities() { await cmd('kill @e[type=!player]'); },
        /** Holds the world at noon. */
        async freezeDay() { await rule('advance_time', 'doDaylightCycle', false); await cmd('time set noon'); },
        /** Stops the world making mobs of its own. */
        async noSpawning() { await rule('spawn_mobs', 'doMobSpawning', false); },
        /** Stops plants growing and everything else the world does to a block now and then. */
        async noRandomTicks() { await rule('random_tick_speed', 'randomTickSpeed', 0); },
        /** Summons a mob that stays where it is put and does nothing at all. */
        async summonStill(kind, x, y, z) { await cmd(`summon ${kind} ${x} ${y} ${z} {NoAI:1b,PersistenceRequired:1b}`); },
        /** Summons a mob that does as its kind does, and stays in the world. */
        async summon(kind, x, y, z) { await cmd(`summon ${kind} ${x} ${y} ${z} {PersistenceRequired:1b}`); },
        /** Sets a wooden door in a cell and the one over it, shut, across the way east and west. */
        async door(x, y, z) {
            await cmd(`setblock ${x} ${y} ${z} oak_door[half=lower,facing=east]`);
            await cmd(`setblock ${x} ${y + 1} ${z} oak_door[half=upper,facing=east]`);
        },
        /** Sets a bed in a cell and the next one south, its head to the south. */
        async bed(x, y, z) {
            await cmd(`setblock ${x} ${y} ${z} red_bed[part=foot,facing=south]`);
            await cmd(`setblock ${x} ${y} ${z + 1} red_bed[part=head,facing=south]`);
        },
        /** Stands a wooden sign in a cell, with nothing written on it. */
        async sign(x, y, z) { await cmd(`setblock ${x} ${y} ${z} oak_sign`); },
        /** Sets a double chest in a cell and the next one east, its front to the north. */
        async doubleChest(x, y, z) {
            await cmd(`setblock ${x} ${y} ${z} chest[facing=north,type=left]`);
            await cmd(`setblock ${x + 1} ${y} ${z} chest[facing=north,type=right]`);
        },
        /** Puts `count` of an item in one slot of a container block. */
        async putInSlot(x, y, z, slot, item, count = 1) {
            await cmd(`item replace block ${x} ${y} ${z} container.${slot} with ${item} ${count}`);
        },
        /**
         * What a container block really holds, slot by slot, as the server says and not as the bot believes:
         * `{ name, count }` or null for each of its `slots`.
         */
        async contents(x, y, z, { slots = 27 } = {}) {
            const mark = server.log.length;
            await cmd(`data get block ${x} ${y} ${z} Items`);
            const answer = () => server.log.slice(mark).match(/has the following block data: (.*)|is not a block entity|Found no elements matching|is not loaded/);
            await waitFor(() => answer() !== null, 5000, () => `no answer about what is in the block at ${x}, ${y}, ${z}`);
            const items = answer()[1];
            assert.ok(items !== undefined, `no container at ${x}, ${y}, ${z}: the server says "${answer()[0]}"`);
            const held = new Array(slots).fill(null);
            for (const entry of printedItems(items)) {
                held[Number(entry.match(/Slot: (\d+)b/)[1])] = { name: entry.match(/id: "minecraft:([a-z0-9_]+)"/)[1], count: Number(entry.match(/count: (\d+)/)?.[1] ?? 1) };
            }
            return held;
        },
        /** Sets off a creeper's blast at a spot, a second on. It breaks no blocks. */
        async blast(x, y, z) { await cmd(`summon creeper ${x} ${y} ${z} {Fuse:1s,ignited:1b,ExplosionRadius:0b,NoAI:1b}`); },
        /**
         * Whether the server holds a block of that name in a cell, asked of the server itself and not of what
         * any bot was sent.
         */
        async isBlock(x, y, z, name) {
            const mark = server.log.length;
            await cmd(`execute if block ${x} ${y} ${z} minecraft:${name}`);
            await waitFor(() => /Test (passed|failed)/.test(server.log.slice(mark)), 5000, () => `no answer about the block at ${x}, ${y}, ${z}`);
            return /Test passed/.test(server.log.slice(mark));
        },
        /** Whether the world has a mob of that kind, asked of the server. */
        async isThere(kind) {
            const mark = server.log.length;
            await cmd(`execute if entity @e[type=${kind}]`);
            await waitFor(() => /Test (passed|failed)/.test(server.log.slice(mark)), 5000, () => `no answer about a ${kind}`);
            return /Test passed/.test(server.log.slice(mark));
        },
        /** Throws if the server refused a `fill` for being too big. */
        fillsFit() { assert.doesNotMatch(server.log, /Too many blocks/, 'no fill was too big for the server'); },
        /** The server's own log so far, for a check of what it said. */
        get log() { return server.log; },
        stop: () => server.stop(),
    };
}

// The stage for each edition, by the name --edition= takes.
const STAGES = { java: javaStage };
