// Carries out the calls a model makes of its tools through TOOL_CALL (points.js), for the code that makes each: the
// Task's loop, the Brain's, and the text commands of a model without native tools.
import { run } from '../framework/index.js';
import { toolResultText } from '../tool_result.js';
import { TOOL_CALL } from './points.js';
import { executeCommand, getCommand, parseCommandMessage } from './index.js';

/** What a call is when every interceptor has passed it on: it is carried out. One function, so its runner is kept. */
const PERFORM = (call, { perform }) => perform(call);

/**
 * Carries out one tool call through TOOL_CALL.
 * @param {object} agent
 * @param {{id: string|null, name: string, arguments: object}} call
 * @param {object} how
 * @param {'task'|'conversation'|'brain'} how.by - who called it
 * @param {() => boolean} how.stopped - whether its work has been stopped or replaced meanwhile
 * @param {(call: object) => Promise<any>} how.perform - carries it out
 * @returns {Promise<any>} its result
 */
export function carryOut(agent, call, how) {
    return run(agent, TOOL_CALL, PERFORM, call, how);
}

const quoted = value => (typeof value === 'string' ? `"${value.replaceAll('"', '\'')}"` : String(value));

/**
 * Carries out the command in a text model's words through TOOL_CALL, as a call with its arguments by name.
 * @param {object} agent
 * @param {string} commandName - the command's, with its `!`
 * @param {string} message - the model's words, up to the end of the command
 * @param {() => boolean} stopped
 * @returns {Promise<string|undefined>} the command's result
 */
export async function carryOutCommand(agent, commandName, message, stopped) {
    const names = Object.keys(getCommand(commandName, agent)?.params ?? {});
    const parsed = parseCommandMessage(message, agent);
    // Words that are no proper call go on as they are: the command says what is wrong with them.
    const args = typeof parsed === 'string' ? {} : Object.fromEntries(names.map((name, i) => [name, parsed.args[i]]).filter(([, value]) => value !== undefined));
    const call = { id: null, name: commandName.slice(1), arguments: args };
    let own;
    const result = await carryOut(agent, call, {
        by: 'conversation', stopped,
        async perform({ arguments: given }) {
            const text = given === args ? message : `${commandName}(${names.filter(name => given[name] !== undefined).map(name => quoted(given[name])).join(', ')})`;
            return own = await executeCommand(agent, text);
        },
    });
    return result === own ? result : toolResultText(result);
}
