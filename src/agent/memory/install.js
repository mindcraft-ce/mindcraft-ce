// Turns world memory on for one agent, behind its own setting (`world_memory`), with fair play on or off.
//
// Memory records only what was in view. Those are perception's eyes (perception/perception.js): it says what the
// bot saw, and only that is stored, so memory is never x-ray. Memory needs the eyes and nothing else of fair play.
// With fair play on, memory records under fair play's rules of sight and fair play answers from memory's
// perception, so the two see alike and a search finds what the bot remembers as well as what it sees. With fair
// play off, memory records under strict sight all round the bot (nothing behind a wall, in every direction), and
// world.js keeps answering as the stock bot does: what memory holds is asked for with !recall.
//
// Each world and dimension gets its own memory: a spawn in a new dimension closes one and opens another.
import { defineModule, runAlone } from '../framework/index.js';
import { createPerception } from '../perception/perception.js';
import { sightRules } from '../perception/rules.js';
import { resolvePolicy } from '../fairplay/policy.js';
import { scopeOf } from '../scope/scope.js';
import { withNotes } from './commands.js';
import { createRecorder } from './recorder.js';
import { openMemory } from './store.js';
import { RECORDER, STORE, memoryQuestions } from './handle.js';

/**
 * Opens the memory for a scope, and makes the recorder that fills it and the perception that answers
 * from it.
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
 * The rules of sight memory records under with fair play off: strict sight all round the bot. Only what a line
 * from its eyes reaches, in every direction, as nothing turns the bot to look.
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
    setup,
});

/**
 * Sets world memory up on an agent by hand: a test, a live scene, a host of its own. An agent that has it
 * already is handed the handle it has.
 * @param {object} agent - the CE Agent, after initModes
 * @param {object} [options] - the module's options (see `setup`), and `config`, the settings to go by; the
 *   profile's own win
 * @returns {object|null} the memory handle (also on agent.worldMemory), or null when `world_memory` is off
 */
export const installWorldMemory = (agent, options) => agent.worldMemory ?? runAlone(worldMemory, agent, options);

/**
 * Opens memory at every spawn into a new world or dimension, records what the bot sees, saves it, and adds what
 * the bot noticed had changed to the result of the action it noticed it during. Listed before fair play
 * (src/agent/modules.js), so that fair play can see with memory's eyes.
 * @param {object} ctx - the module's context. Its options: `rules`, the rules of sight to record under (fair
 *   play's when it is on, else RECORDING_RULES); `memoryDir`, where each world's memory is kept;
 *   `perceptionOptions`, passed on to createPerception; `saveEveryMs`; `proc`, the process whose exit and stop
 *   signals make the last save (tests pass their own)
 * @returns {object} the memory handle (also on agent.worldMemory)
 */
function setup(ctx) {
    const { agent } = ctx;
    const { rules = null, memoryDir = null, perceptionOptions = {}, saveEveryMs = 60_000, proc = process } = ctx.options;
    const merged = { ...ctx.config, ...ctx.profile };
    const bot = agent.bot;
    const policy = resolvePolicy(merged);
    const sight = rules ?? (policy.mode === 'off' ? RECORDING_RULES : policy);
    const worldDir = memoryDir ?? `./bots/${agent.name}/memory`;
    const perceptionListeners = new Set();
    // The store and the recorder are memory's own, under keys only its files hold (handle.js); code elsewhere
    // asks the handle's questions instead.
    const handle = {
        [STORE]: null, [RECORDER]: null,
        perception: null, scope: null, rules: sight,
        /** The action result with any change the bot noticed along the way added, once each. */
        withNotes: result => withNotes(result, handle[STORE]),
        /**
         * Calls `listener(perception)` with each new perception memory opens (one per world and dimension),
         * and with the one open now. Fair play sees with it.
         * @returns {() => void} stops listening
         */
        onPerception(listener) {
            perceptionListeners.add(listener);
            if (handle.perception) listener(handle.perception);
            return () => perceptionListeners.delete(listener);
        },
        /** Saves what the bot remembers. The timer's saves get a few milliseconds and carry on next time. */
        save({ budgetMs = 8 } = {}) {
            try {
                handle[STORE]?.save({ budgetMs });
            } catch (error) { console.warn('[world memory] Could not save what the bot remembers:', error.message); }
        },
    };
    Object.defineProperties(handle, Object.getOwnPropertyDescriptors(memoryQuestions(handle)));

    // Each spawn may be a new dimension (or a new world identity), and each scope has its own memory.
    const onSpawn = () => {
        const scope = scopeOf(bot, merged);
        if (handle.scope === scope && handle.perception) return;
        handle.save({ budgetMs: Infinity });
        handle[RECORDER]?.stop();
        handle.perception?.stop();
        handle.scope = scope;
        const { memory, recorder, perception } = attachWorldMemory({ bot, rules: sight, scope, baseDir: worldDir, perceptionOptions });
        Object.assign(handle, { [STORE]: memory, [RECORDER]: recorder, perception });
        recorder.start();
        perception.start();
        for (const listener of perceptionListeners) listener(perception);
    };
    bot.on('spawn', onSpawn);
    if (bot.entity?.position && bot.registry) onSpawn(); // already spawned (tests, late install)

    const saveTimer = setInterval(() => handle.save(), saveEveryMs);
    saveTimer.unref?.();
    // The last save is made as the process ends. A bot's 'end' is not enough: agent.js ends the process on a
    // disconnect before memory's own 'end' listener runs, and a stop (cleanKill, or the MindServer's SIGINT)
    // ends it with no 'end' at all. Every save is synchronous, so one made on 'exit' is written whole. A stop
    // signal is caught for the save and raised again, so the process still ends by that signal.
    const saveAll = () => handle.save({ budgetMs: Infinity });
    const onSignal = signal => { saveAll(); releaseProcess(); proc.kill(proc.pid, signal); };
    const signals = { SIGINT: () => onSignal('SIGINT'), SIGTERM: () => onSignal('SIGTERM') };
    const releaseProcess = () => {
        proc.off('exit', saveAll);
        for (const [signal, listener] of Object.entries(signals)) proc.off(signal, listener);
    };
    proc.on('exit', saveAll);
    for (const [signal, listener] of Object.entries(signals)) proc.on(signal, listener);
    bot.on('end', () => {
        clearInterval(saveTimer);
        releaseProcess();
        handle[RECORDER]?.stop();
        handle.perception?.stop();
        saveAll();
    });

    // What the bot noticed had changed is told with the result of the action it was doing at the time.
    if (agent.actions?.runAction) {
        const runAction = agent.actions.runAction.bind(agent.actions);
        agent.actions.runAction = async (label, fn, options) => handle.withNotes(await runAction(label, fn, options));
    }

    agent.worldMemory = handle;
    console.log('[world memory] On.');
    return handle;
}
