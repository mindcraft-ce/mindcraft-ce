// A test's agent with the vision module, set up by hand (docs/framework.md).
import { runAlone } from '../../src/agent/framework/index.js';
import { vision } from '../../src/agent/vision/index.js';

/**
 * Sets the vision module up on a test's agent as starting the agent would: with the settings of the moment, so
 * it has the look commands when they turn vision on, and not when they don't. No picture is drawn: the camera
 * the module makes, once the agent's bot is in the world, is `interpreter`.
 * @param {object} [agent]
 * @param {object} [interpreter] - a stand-in for the vision interpreter
 * @returns {object} the agent
 */
export function withVision(agent = {}, interpreter = {}) {
    runAlone(vision, agent, { interpreter: () => interpreter });
    return agent;
}
