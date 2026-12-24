// The agent's camera, as the look commands and native vision's tools ask for it (docs/framework.md).
import { ask, defineSlot } from '../framework/index.js';

/**
 * The agent's vision interpreter (vision_interpreter.js): its camera, the folder its pictures go in, and why
 * the camera could not start, if it couldn't. The vision module answers, once the bot is in the world. With no
 * answer (vision off, or the bot not in the world yet), null.
 */
export const VISION = defineSlot({ name: 'vision', about: 'The agent\'s camera and what it makes of a picture' });

/** The agent's vision interpreter, or null. */
export const visionOf = agentOrBot => ask(agentOrBot, VISION);
