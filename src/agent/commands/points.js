// The commands the model has, as a registry modules add to (docs/framework.md).
//
// Mindcraft-CE's commands are one list, the same for every agent (index.js). What a module adds is its agent's
// own: it is there for that agent alone, leaves with the module, and never takes a name from another by
// accident.
import { defineRegistry } from '../framework/index.js';
import { addCommand } from './index.js';

/**
 * The commands: `ctx.register(COMMANDS, command, { action })`. A command is shaped like Mindcraft-CE's own
 * (`name` starting with "!", `description`, `params`, `perform(agent, ...args)`).
 * - `action: true` says the command makes the bot do something, as opposed to answering a question.
 * A name that is taken is an error: one of the two commands would go missing.
 * Read them with `getCommand(name, agent)` and `getCommands(agent)` (index.js): asked with no agent, those
 * answer Mindcraft-CE's commands alone.
 */
export const COMMANDS = defineRegistry({
    name: 'commands', about: 'The commands the model has',
    put: ({ kernel }, command, options = {}) => addCommand(kernel, command, options),
});
