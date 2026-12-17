// Running modules by hand: a test, a live scene, or a host that puts modules together its own way.
//
// An agent started the usual way gets all its modules from the list (src/agent/modules.js). Here one module is
// set up on whatever agent it is handed, which gets a kernel if it has none yet, so modules set up one after
// another on the same agent meet at the same points.
import settings from '../settings.js';
import { createKernel, kernelOf } from './kernel.js';
import { followBot } from './bot_lifetimes.js';

/**
 * The agent's kernel, made if it has none: bound to its bot and following the bot's lifetimes.
 * @param {object} agent - the agent, or anything with a `bot` (and a `prompter.profile`, when it has a profile)
 * @returns {object}
 */
export function kernelFor(agent) {
    const held = kernelOf(agent);
    if (held) return held;
    // A kernel is one agent's: the one its modules are handed as `ctx.agent`, and whose profile they read. The
    // kernel this bot has was made for another object, so a module set up through it would be handed that one.
    if (kernelOf(agent.bot)) throw new Error('This bot already has a kernel, made for another agent object: set the module up on that one, or on this agent before anything is attached to its bot by itself');
    const kernel = createKernel({ agent, config: settings, profile: agent.prompter?.profile ?? {} });
    const bot = agent.bot;
    if (bot && typeof bot === 'object') {
        kernel.bind(bot);
        followBot(kernel, bot);
    }
    return kernel;
}

/**
 * Sets one module up on an agent. A module already set up on it is an error: take it off first (`ctx.stop`, or
 * the kernel's `remove`).
 * @param {import('./module.js').Manifest} manifest
 * @param {object} agent
 * @param {object} [options] - the module's `ctx.options`; its `config` is the module's settings, in place of
 *   settings.js
 * @returns {any} the module's handle (what its setup returned), or null when its settings leave it off
 */
export function runAlone(manifest, agent, options = {}) {
    const kernel = kernelFor(agent);
    if (!kernel.enables(manifest, options)) return null;
    return kernel.add(manifest, options).handle;
}

/**
 * Sets several modules up on an agent together, in the order given, as a start sets up the whole list: on a bot
 * already in the world, each is told of the lifetimes that have come only once all are set up. A module the
 * agent has already is left as it is.
 * @param {import('./module.js').Manifest[]} manifests
 * @param {object} agent
 * @param {object} [options] - every module's `ctx.options`; its `config` is their settings, in place of settings.js
 * @returns {any[]} each module's handle, in the order given: null for one its settings leave off
 */
export function runTogether(manifests, agent, options = {}) {
    const kernel = kernelFor(agent);
    const fresh = manifests.filter(manifest => !kernel.module(manifest.name));
    kernel.load(fresh, { options: Object.fromEntries(fresh.map(manifest => [manifest.name, options])) });
    return manifests.map(manifest => kernel.module(manifest.name)?.handle ?? null);
}
