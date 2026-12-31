// The agent's modules: the one file that names them all.
//
// The order of this list is the order: of setup, and of everything the modules attach to the same point. Nothing
// is sorted and no order is worked out from what a module needs, so a change of order is a change to this list.
// Modules named in the `extra_modules` setting come after these, in the order named. See docs/framework.md.
import settings from './settings.js';
import { createKernel, followBot, kernelOf, loadExtraModules } from './framework/index.js';
import { scopeOf } from './scope/scope.js';
import selfPrompting from './self_prompting/index.js';
import vision from './vision/index.js';
import tickReflexes from './tick_reflexes/index.js';
import worldMemory from './memory/index.js';
import fairPlay from './fairplay/index.js';
import smelting from './smelting/index.js';
import ownerNotes from './owner_notes/index.js';
import situation from './situation/index.js';
import pageControls from './page/index.js';
import browserView from './browser_view/index.js';
import liveLog from './live_log/index.js';

/** The built-in modules, in order. Each is off unless its setting turns it on, but for those that say otherwise. */
export const MODULES = Object.freeze([
    // The agent's goal (`!goal`): it prompts itself toward it while idle. Always on.
    selfPrompting,
    // The camera (`allow_vision`), while fair play does not limit sight.
    vision,
    // What the bot does on every physics tick, whatever else moves it: the shield, the lava guard. Always on.
    tickReflexes,
    // The bot remembers what it has seen (`world_memory`).
    worldMemory,
    // Every world search answers only from what the bot can see (`fair_play`).
    fairPlay,
    // A furnace is loaded with its fuel, shut, and come back to (`smelting`).
    smelting,
    // What the bot's owner wrote for it is in the instructions of its models (`owner_notes`).
    ownerNotes,
    // Each request ends with what is worth acting on: a full bag, nightfall (`situation`).
    situation,
    // What a person can do to the bot from the MindServer page. Always on, and it does nothing by itself.
    pageControls,
    // A page that shows a person what the bot sees (`render_bot_view`). It does nothing to the bot.
    browserView,
    // Last: it tells the page what the others did (`live_log`).
    liveLog,
]);

// How long the modules have to finish at the end. The MindServer kills a process it asked to stop after 5 s.
const END_DEADLINE_MS = 3000;

/**
 * The modules an agent with these settings runs: the built-in ones, then its `extra_modules`. Read before the
 * bot is made, because loading a file takes a moment and the modules must be set up in the same tick as the bot.
 * @param {object} [config] - the settings
 * @returns {Promise<object[]>} the manifests, in order
 */
export async function listModules(config = settings) {
    return [...MODULES, ...await loadExtraModules(config.extra_modules ?? [])];
}

/**
 * Sets up an agent's modules, once it has its bot, and has the bot's lifetimes told to them. A module that fails
 * to set up throws from here, which stops the agent. One that fails later, at a spawn or a change of world, stops
 * it too, through its exit, so the history and the other modules' files are saved first.
 * @param {object} agent - the agent, with `bot` and `prompter`
 * @param {object[]} manifests - from `listModules`
 * @param {object} [options]
 * @param {object} [options.config] - the settings
 * @returns {object} the agent's kernel
 */
export function startModules(agent, manifests, { config = settings } = {}) {
    const onFailure = error => {
        if (typeof agent.exit !== 'function') throw error;
        console.error(`[modules] ${agent.name}: ${error.message}`, error.cause?.stack ?? error.stack ?? '');
        if (agent.spawned && typeof agent.cleanKill === 'function') agent.cleanKill(`A module failed: ${error.message}`, 1);
        else agent.exit(1);
    };
    const kernel = createKernel({ agent, config, profile: agent.prompter?.profile ?? {}, onFailure });
    kernel.bind(agent.bot);
    kernel.load(manifests);
    followBot(kernel, agent.bot, { scope: bot => scopeOf(bot, config), onFailure });
    return kernel;
}

/**
 * What the modules must do before the process exits (save their files), waited for up to a deadline. An agent
 * that never got its modules has nothing to wait for.
 * @param {object} agent
 * @param {{reason?: string|null}} [why] - why the agent is ending, told to the modules
 * @returns {Promise<void>}
 */
export async function endModules(agent, { reason = null } = {}) {
    await kernelOf(agent)?.end({ deadlineMs: END_DEADLINE_MS, reason });
}

/**
 * The modules' end for a process that is going already and waits for nothing (an uncaught error, a
 * `process.exit` that did not come through the agent's): every "end" handler is called, and what it does at once
 * is done. World memory's last save is synchronous, so it is written. After `endModules` this does nothing: the
 * end comes once.
 * @param {object} agent
 */
export function endModulesNow(agent) {
    kernelOf(agent)?.end({ deadlineMs: 0 });
}
