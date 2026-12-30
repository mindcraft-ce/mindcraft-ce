// Smelting as a module of the agent: when it is on, and what it sets up.
//
// Smelting is its own feature behind its own setting (`smelting`), and needs no other module: with fair play off
// it finds furnaces the way the stock skill does, and with fair play on only the ones the bot has seen or
// remembers, because it asks world.js. It answers the SMELT_WAY slot (library/points.js), which `smeltItem` and
// `clearNearestFurnace` ask first, so `!smeltItem`, `!clearFurnace` and model-written code all smelt this way.
// It adds `!loadFurnace`, `!collectFurnace` and `!furnaces` for a furnace loaded and left, and says on the next
// result when one should be done.
import { defineModule, runAlone } from '../framework/index.js';
import { COMMANDS } from '../commands/points.js';
import * as skills from '../library/skills.js';
import * as world from '../library/world.js';
import { worldQueries } from '../library/world_queries.js';
import { SMELT_WAY } from '../library/points.js';
import { RESULT } from '../turn/points.js';
import { WORLD_MEMORY } from '../memory/points.js';
import { editionOf } from '../edition/index.js';
import { scopeOf } from '../scope/scope.js';
import { scopeDir } from '../scope/files.js';
import { loadJobs } from './jobs.js';
import { smeltingCommands, withReadyNotes } from './commands.js';
import { smeltingSkills } from './smelt.js';

/** Smelting, as a module of the agent (docs/framework.md). */
export const smelting = defineModule({
    name: 'smelting',
    about: 'Loads a furnace, leaves, and comes back when it is done',
    enabled: config => config.smelting === true,
    settings: ['smelting'],
    setup,
});

/**
 * Sets smelting up on an agent by hand: a test, a live scene, a host of its own.
 * @param {object} agent
 * @param {object} [options] - the module's options (see `setup`), and `config`, the settings to go by
 * @returns {object|null} what `setup` returns, or null when the settings leave it off
 */
export const installSmelting = (agent, options) => runAlone(smelting, agent, options);

/**
 * @param {object} ctx - the module's context. Its options: `jobsDir`, the folder the smelting jobs are kept in,
 *   one folder per world
 * @returns {object|null} what was set up (the smelting skills, `jobs` and the `commands` added), or null for an
 *   agent with no bot
 */
function setup(ctx) {
    const { agent, config } = ctx;
    const { jobsDir = null } = ctx.options;
    if (!agent?.bot) return null;
    const baseDir = jobsDir ?? `./bots/${agent.name}/smelting`;

    // What the bot left smelting where, for the world it is in now. Opened when first asked for, and
    // again when the bot turns out to be somewhere else (the Nether has its own furnaces at the same
    // coordinates). Written out each time it changes: a job is worth keeping through a crash.
    let book = null;
    const jobs = () => {
        const scope = scopeOf(agent.bot, config);
        if (book?.scope !== scope) book = loadJobs(scopeDir(baseDir, scope), { scope });
        return book;
    };
    const saveJobs = () => {
        if (!book?.dirty) return;
        try { book.save(scopeDir(baseDir, book.scope)); }
        catch (error) { console.warn('[smelting] Could not save what is smelting where:', error.message); }
    };

    const way = smeltingSkills({
        world,
        skills,
        blockAt: (bot, pos) => worldQueries(bot).blockAt(bot, pos),
        editionOf,
        jobs,
        saveJobs,
        // Furnaces world memory last saw holding an empty bucket (a lava load leaves one in the fuel slot):
        // where the bot can get a bucket for a lava farm. Only furnaces: a bucket in a chest may be someone's.
        knownBuckets: bot => {
            const memory = ctx.ask(WORLD_MEMORY);
            if (!memory || !bot.entity?.position) return [];
            const furnace = name => editionOf(bot.registry).furnaceOf({ name }) !== null;
            // An empty bucket only: with none remembered anywhere, "bucket" also finds lava and water buckets.
            return memory.findItem('bucket', bot.entity.position, { limit: 8 })
                .filter(hit => furnace(hit.name) && hit.items.bucket > 0).slice(0, 3);
        },
    });
    ctx.provide(SMELT_WAY, way);

    const commands = smeltingCommands(way);
    for (const { command, action } of commands) ctx.register(COMMANDS, command, { action });

    // A furnace left working should be done by now: said once, on the next result the model reads, as a
    // player glances at the time while doing something else.
    ctx.intercept(RESULT, 'notes', (next, text) => {
        const words = next(text);
        let notes = [];
        try { notes = way.readyNotes(agent.bot); }
        catch (error) { console.warn('[smelting] Could not check the furnaces left working:', error.message); }
        return withReadyNotes(words, notes);
    });
    return { ...way, jobs, commands: commands.map(({ command }) => command.name) };
}
