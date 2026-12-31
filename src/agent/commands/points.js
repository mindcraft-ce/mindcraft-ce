// The commands the model has, as a registry modules add to (docs/framework.md).
//
// Mindcraft-CE's commands are one list, the same for every agent (index.js). What a module adds is its agent's
// own: it is there for that agent alone, leaves with the module, and never takes a name from another by
// accident.
import { definePipeline, defineRegistry } from '../framework/index.js';
import { addCommand } from './index.js';
import { toolResult } from '../tool_result.js';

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

/**
 * A call the model made of one of its tools, from when it is about to be carried out to its result: `(call, how)`.
 * Run by `carryOut` (tool_call.js) for each tool the Task or a single agent calls, each tool of the Brain's, and each
 * command a text model writes. What a player types, or runs from the MindServer page, is no call of the model's.
 *
 * `call` is `{ id, name, arguments }`: the model's, or for a text command the same made from its words, with no `id`.
 * `how` is `{ by, stopped, perform }`: `by` is who called it (`task`, `conversation` or `brain`), and `stopped()` says
 * whether the work the call belongs to has been stopped or replaced meanwhile. Whoever keeps a call waiting asks it
 * again and again, and lets go when it says yes: until then a stop has nothing to end. `perform` is what carries the
 * call out; an interceptor passes `how` on as it is. It answers the tool's result, a string or a structured one
 * (src/agent/tool_result.js). A refused call answers a `blocked` result with the refusal's words.
 * - `review`: whether the call is carried out, and with what arguments: `next({ ...call, arguments }, how)`.
 * - `record`: what is really carried out, for whoever keeps a record of it.
 *
 * It is not `ACTION` (src/agent/action/points.js): a query is a call too, and a mode's action is none. So whatever
 * waits here holds up the model's own work alone.
 */
export const TOOL_CALL = definePipeline({
    name: 'tool_call', about: 'A tool call of the model\'s, until its result', bands: ['review', 'record'],
    refused: refusal => toolResult('blocked', refusal.message, refusal.code ?? 'refused'),
});
