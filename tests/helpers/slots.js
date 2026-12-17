// Answers a slot by hand, for a test that stands in for the module that would (docs/framework.md).
import { kernelFor, kernelOf } from '../../src/agent/framework/index.js';

const answers = new WeakMap(); // kernel -> Map(slot -> takes the answer back)

/**
 * Makes `value` a slot's answer for an agent or a bot, in place of any answer given this way before. null
 * takes the answer back, so the slot's fallback stands again.
 * @param {object} agentOrBot - an agent (it has a `bot`), or a bot by itself
 * @param {object} slot - from a points.js
 * @param {any} value
 */
export function answer(agentOrBot, slot, value) {
    // A bot by itself: the kernel of whatever agent it has, or one made for it alone.
    const kernel = agentOrBot.bot ? kernelFor(agentOrBot) : kernelOf(agentOrBot) ?? kernelFor({ bot: agentOrBot });
    if (!answers.has(kernel)) answers.set(kernel, new Map());
    const given = answers.get(kernel);
    given.get(slot)?.();
    given.delete(slot);
    if (value !== null) given.set(slot, kernel.provide(slot, value, 'test'));
}
