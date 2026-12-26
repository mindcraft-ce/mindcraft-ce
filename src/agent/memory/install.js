// Turns world memory on for one agent, behind its own setting (`world_memory`), with fair play on or off.
//
// Memory records only what was in view. Those are perception's eyes (perception/perception.js): it says what the
// bot saw, and only that is stored, so memory is never x-ray. Memory needs the eyes and nothing else of fair play,
// and imports none of it. Under rules of sight another module answers (perception/points.js `SIGHT_RULES`: fair
// play's), memory records under those and its perception is the one the bot goes by, so the two see alike and a
// search finds what the bot remembers as well as what it sees. With no rules in force, memory makes a perception
// just to record, under strict sight all round the bot (nothing behind a wall, in every direction), and world.js
// keeps answering as the stock bot does: what memory holds is asked for with !recall.
//
// Each world and dimension gets its own memory: a spawn in a new dimension closes one and opens another.
import { ask, defineModule, runAlone } from '../framework/index.js';
import { PERCEPTION, SIGHT_RULES } from '../perception/points.js';
import { WORLD_MEMORY } from './points.js';
import { OPEN_BLOCK } from '../body/points.js';
import { RESULT } from '../turn/points.js';
import { COMMANDS } from '../commands/points.js';
import { createPerception } from '../perception/perception.js';
import { sightRules } from '../perception/rules.js';
import { scopeOf } from '../scope/scope.js';
import { memoryList, withNotes } from './commands.js';
import { createRecorder } from './recorder.js';
import { openMemory } from './store.js';
import { RECORDER, STORE, memoryQuestions } from './handle.js';
import { fromAbove } from './from_above.js';
import { PAGE_REQUESTS } from '../page/points.js';

/**
 * Opens the memory for a scope, and makes the recorder that fills it and the perception that answers
 * from it. Nothing is started, and nothing is attached to the bot. Whoever calls this starts the two, and tells
 * the recorder of each container the bot opens (`recorder.opened(block, window)`), as the module does from an
 * observer of the bot's openBlock (`OPEN_BLOCK`, src/agent/body/points.js).
 * @param {object} options
 * @param {object} options.bot - the mineflayer bot, spawned
 * @param {object} options.rules - the rules of sight perception works under (perception/rules.js)
 * @param {string} options.scope - which world and dimension, from `scopeOf` in scope/scope.js
 * @param {string} options.baseDir - the folder holding every scope's memory
 * @param {object} [options.perceptionOptions] - passed on to createPerception
 * @returns {{memory: object, recorder: object, perception: object}}
 */
export function attachWorldMemory({ bot, rules, scope, baseDir, perceptionOptions = {} }) {
    // The recorder and perception need each other: perception answers from what the recorder wrote,
    // and the recorder looks with perception's eyes. The recorder is made first and given its eyes after.
    let recorder = null;
    const memory = openMemory({ baseDir, scope, canWalkStraight: (a, b) => recorder.canWalkStraight(a, b) });
    recorder = createRecorder({ bot, memory });
    const perception = createPerception({ bot, rules, memory: recorder.view, ...perceptionOptions });
    recorder.attach(perception);
    return { memory, recorder, perception };
}

/**
 * The rules of sight memory records under when none are in force: strict sight all round the bot. Only what a
 * line from its eyes reaches, in every direction, as nothing turns the bot to look.
 */
export const RECORDING_RULES = sightRules({ fov_degrees: 360 });

/** World memory, as a module of the agent (docs/framework.md). */
export const worldMemory = defineModule({
    name: 'world_memory',
    about: 'The bot remembers what it has seen: chests, places, the ground it walked',
    // Off unless `world_memory` is true; a profile's own `world_memory` wins for its bot.
    enabled: (config, profile) => ({ ...config, ...profile }).world_memory === true,
    // The two files that only know about blocks: what a chest, a door or a crop is, and block states by name.
    shares: ['kinds.js', 'block_state.js'],
    settings: ['world_memory'],
    // The rules of sight it records under are asked for once, as it opens a world.
    follows: ['fair_play'],
    setup,
});

/**
 * Sets world memory up on an agent by hand: a test, a live scene, a host of its own. An agent that has it
 * already is handed the handle it has. With fair play as well, on a bot already in the world, set the two up
 * together (`runTogether`, naming both): memory asks for the rules of sight as it opens a
 * world, and on such a bot it opens at once.
 *
 * The last save is made at the end of the agent's kernel, and when the bot's connection ends. An Agent comes to
 * that end on every way out of its process; a host of its own calls `kernelOf(agent).end()` before it lets its
 * process go.
 * @param {object} agent - the CE Agent, after initModes
 * @param {object} [options] - the module's options (see `setup`), and `config`, the settings to go by; the
 *   profile's own win
 * @returns {object|null} the memory handle (also on agent.worldMemory), or null when `world_memory` is off
 */
export const installWorldMemory = (agent, options) => agent.worldMemory ?? runAlone(worldMemory, agent, options);

/**
 * Opens memory in every world and dimension the bot comes to, records what the bot sees, saves it, and adds what
 * the bot noticed had changed to the next result the model reads. Under rules of sight another
 * module answers (`SIGHT_RULES`), it records under those and its perception is the bot's (`PERCEPTION`).
 * @param {object} ctx - the module's context. Its options: `rules`, the rules of sight to record under whatever
 *   else is in force; `memoryDir`, where each world's memory is kept; `perceptionOptions`, passed on to
 *   createPerception; `saveEveryMs`
 * @returns {object} the memory handle (also on agent.worldMemory)
 */
function setup(ctx) {
    const { agent, bot } = ctx;
    const { rules = null, memoryDir = null, perceptionOptions = {}, saveEveryMs = 60_000 } = ctx.options;
    const merged = { ...ctx.config, ...ctx.profile };
    const worldDir = memoryDir ?? `./bots/${agent.name}/memory`;
    // The store and the recorder are memory's own, under keys only its files hold (handle.js); code elsewhere
    // asks the handle's questions instead.
    const handle = {
        [STORE]: null, [RECORDER]: null,
        perception: null, scope: null, rules,
        /** A result, or its words, with any change the bot noticed along the way added, once each. */
        withNotes: result => withNotes(result, handle[STORE]),
        /** Saves what the bot remembers. The timer's saves get a few milliseconds and carry on next time. */
        save({ budgetMs = 8 } = {}) {
            try {
                handle[STORE]?.save({ budgetMs });
            } catch (error) { console.warn('[world memory] Could not save what the bot remembers:', error.message); }
        },
    };
    Object.defineProperties(handle, Object.getOwnPropertyDescriptors(memoryQuestions(handle)));

    /**
     * Stops looking and saves everything. The kernel calls it when the world's stretch ends (another world is
     * opened, or the module is taken off), and it is called at the end and when the bot's connection ends.
     * Every save is synchronous, so it is written whole by the time this returns.
     */
    const close = () => {
        handle[RECORDER]?.stop();
        handle.perception?.stop();
        handle.save({ budgetMs: Infinity });
    };

    // Every world and dimension has its own memory, opened when the bot comes to it, and closed by the kernel
    // when the bot leaves it. A respawn in the same one is not a new scope, and changes nothing.
    ctx.at('scope', life => {
        const scope = scopeOf(bot, merged);
        // The rules of sight in force are asked for now, not at setup, so that it does not matter which module
        // was set up first. With none in force memory looks for itself, all round the bot.
        const inForce = ask(bot, SIGHT_RULES);
        handle.rules = rules ?? inForce ?? RECORDING_RULES;
        handle.scope = scope;
        const { memory, recorder, perception } = attachWorldMemory({ bot, rules: handle.rules, scope, baseDir: worldDir, perceptionOptions });
        Object.assign(handle, { [STORE]: memory, [RECORDER]: recorder, perception });
        recorder.start();
        perception.start();
        life.own(close);
        // Under rules in force, what memory perceives is what the bot perceives.
        if (inForce) life.provide(PERCEPTION, perception);
    });

    const saveTimer = ctx.every(saveEveryMs, () => handle.save());
    saveTimer.unref?.();
    // The last save: when the bot's connection ends, and at the agent's end, which comes without it when the
    // agent is told to stop. The agent waits for the end before it lets the process go (agent.js `exit`).
    ctx.listen(bot, 'end', close);
    ctx.at('end', close);

    // Every way of opening a container block goes through the bot's openBlock, so one observer of it sees them
    // all, and tells whichever recorder is open now.
    ctx.observe(OPEN_BLOCK, ({ outcome, args, result }) => {
        if (outcome === 'done') handle[RECORDER]?.opened(args[0], result);
    });

    // Any change the bot noticed along the way is added to the next result the model reads, once. Not to an
    // action's result as it is made: a mode's action has a result too, which nobody reads.
    ctx.intercept(RESULT, 'notes', (next, text) => handle.withNotes(next(text)));

    // The model's ways to ask what the bot remembers: this agent's, for as long as it has memory.
    for (const command of memoryList) ctx.register(COMMANDS, command);

    // What it remembers round the bot, drawn on the MindServer page while its map is open there.
    ctx.register(PAGE_REQUESTS, { name: 'memory_map', async answer(_agent, { radius, cut = false } = {}) {
        const memory = handle[STORE], here = bot.entity?.position;
        if (!memory || !here) throw new Error('The bot is not in the world yet.');
        const picture = await fromAbove(memory, here, { radius: Number(radius), top: cut === true ? Math.floor(here.y) + 1 : null,
            minY: bot.game?.minY, height: bot.game?.height });
        return { ...picture, bot: { x: here.x, y: here.y, z: here.z, yaw: bot.entity.yaw ?? 0 }, dimension: bot.game?.dimension ?? null };
    } });

    agent.worldMemory = handle;
    ctx.own(() => { if (agent.worldMemory === handle) delete agent.worldMemory; });
    ctx.provide(WORLD_MEMORY, handle);
    console.log('[world memory] On.');
    return handle;
}
