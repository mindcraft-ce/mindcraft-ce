// Tells a kernel when a bot's lifetimes come.
//
// The kernel knows the lifetimes' names and nothing about the game; this file reads them off a mineflayer bot's
// events. "end" is not here: it is called by whoever ends the process (the agent), before it does.
import { scopeOf } from '../scope/scope.js';

/**
 * Whether the bot's plugins are in: its own methods (`chat`, `dig`, `look`) exist only from then on. mineflayer
 * loads them a tick after it makes the bot.
 */
const pluginsLoaded = bot => typeof bot.chat === 'function' || !!bot.entity;

/**
 * Enters the kernel's lifetimes as the bot reaches them, from now on. A bot that is already past one (plugins
 * in, or standing in the world: a test's, or a module added late) enters it at once. So does a bot that has no
 * events to tell of its life by (a test's stand-in): it is taken as it stands, in the world.
 *
 * At a spawn the order is: "firstSpawn" (the first time only), "scope" (when the world or dimension is not the
 * one of the spawn before), then "spawn".
 * @param {object} kernel
 * @param {object} bot - a mineflayer bot, or a stand-in for one
 * @param {object} [options]
 * @param {(bot: object) => string} [options.scope] - names the world and dimension the bot is in
 * @param {(error: Error) => void} [options.onFailure] - told when a module's handler throws at a lifetime the bot's
 *   events bring, which would otherwise throw inside mineflayer's event, where no one catches it. Left out, the
 *   error is thrown there
 * @returns {() => void} stops telling the kernel, as disposing of the kernel does
 */
export function followBot(kernel, bot, { scope = scopeOf, onFailure = null } = {}) {
    let lastScope = null;
    const guarded = fn => () => {
        if (!onFailure) return fn();
        try { fn(); } catch (error) { onFailure(error); }
    };
    const onPlugins = guarded(() => kernel.enter('plugins'));
    const onSpawn = guarded(() => {
        // A bot whose plugins were never announced (it was handed over already spawned) has them by now.
        kernel.enter('plugins');
        kernel.enter('firstSpawn');
        const now = scope(bot);
        if (now !== lastScope) {
            lastScope = now;
            kernel.enter('scope', now);
        }
        kernel.enter('spawn');
    });
    const tells = typeof bot.on === 'function';
    if (tells) {
        bot.on('inject_allowed', onPlugins);
        bot.on('spawn', onSpawn);
    }
    if (bot.entity || !tells) onSpawn();
    else if (pluginsLoaded(bot)) onPlugins();
    const stop = () => {
        bot.removeListener?.('inject_allowed', onPlugins);
        bot.removeListener?.('spawn', onSpawn);
    };
    // A kernel that is disposed of stops being told.
    kernel.own?.(stop);
    return stop;
}
