// Sets one piece of a module up on a bot by hand, for a test of that piece alone (docs/framework.md).
import { kernelFor, kernelOf } from '../../src/agent/framework/index.js';

let pieces = 0;

/**
 * Runs `setup(ctx)` as a module of its own on the bot's kernel, which is made if the bot has none. Pieces
 * attached one after another stand in the order they were attached, as modules do in the order of the list.
 * @param {object} agentOrBot - an agent (it has a `bot`), or a bot by itself
 * @param {(ctx: object) => any} setup - what a module's setup would do with its `ctx`
 * @returns {any} what `setup` returned
 */
export function attach(agentOrBot, setup) {
    // A bot by itself: the kernel of whatever agent it has, or one made for it alone.
    const kernel = agentOrBot.bot ? kernelFor(agentOrBot) : kernelOf(agentOrBot) ?? kernelFor({ bot: agentOrBot });
    return kernel.add({ name: `piece_${++pieces}`, setup: ctx => setup(ctx) ?? null }).handle;
}
