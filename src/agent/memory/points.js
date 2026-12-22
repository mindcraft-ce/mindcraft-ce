// What world memory offers the agent's other modules (docs/framework.md).
import { defineSlot } from '../framework/index.js';

/**
 * World memory's handle for the bot (handle.js says what can be asked of it), or null when world memory is off.
 * It is answered when the agent's modules are set up, before the bot's first spawn, so that a module can tell
 * then whether memory will be there.
 */
export const WORLD_MEMORY = defineSlot({ name: 'world_memory', about: 'World memory\'s handle: what the bot remembers, and what is asked of it' });
