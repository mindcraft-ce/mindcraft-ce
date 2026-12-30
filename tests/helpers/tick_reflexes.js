// The tick reflexes set up on a bot by itself, for a test that has a bot and no agent: an agent of that bot alone is
// made for it, the same one each time, so a second set-up is the error it is for an agent.
import { installTickReflexes } from '../../src/agent/tick_reflexes/index.js';

const agents = new WeakMap(); // bot -> the agent made for it

/**
 * @param {object} bot - with the tick loop started (startTickPhase)
 * @returns {object} the agent the reflexes were set up on
 */
export function installReflexes(bot) {
    if (!agents.has(bot)) agents.set(bot, { bot });
    const agent = agents.get(bot);
    installTickReflexes(agent);
    return agent;
}
