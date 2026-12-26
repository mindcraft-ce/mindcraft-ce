// The points a message passes (points.js): it is offered to the modules once, where it comes in (MESSAGE), the
// agent's turn at it, answering it or running the command it is, runs under TURN, and what the bot says goes out
// through REPLY.
import { run } from '../framework/index.js';
import { MESSAGE, REPLY, TURN } from './points.js';

/** What MESSAGE answers when no module takes the message. One function, so the pipeline's runner is kept. */
const NOT_TAKEN = () => Promise.resolve(false);

/**
 * Offers a message that has come in to the agent's modules (MESSAGE).
 * @param {object} agent
 * @param {string} source - who it is from (origin.js)
 * @param {string} message
 * @returns {Promise<boolean>} whether a module took it; a taken message is answered, and goes no further
 */
export async function offerMessage(agent, source, message) {
    return (await run(agent, MESSAGE, NOT_TAKEN, source, message)) === true;
}

/**
 * Runs the agent's turn at a message (TURN): `turn(source, ...args)`, round which the modules stand.
 * @param {object} agent
 * @param {Function} turn - the turn itself; the same function each time, for its runner is kept by it
 * @param {string} source - who the turn is for
 * @returns {Promise<any>} what `turn` answers
 */
export function takeTurn(agent, turn, source, ...args) {
    return run(agent, TURN, turn, source, ...args);
}

/**
 * Says words through REPLY: `say(to, message)`, round which the modules stand.
 * @param {object} agent
 * @param {Function} say - says them, and answers where they went (`'chat'`, `'bot'`, or null); the same function
 *   each time, for its runner is kept by it
 * @param {string|null} to - who they are for; null for open chat with no one named
 * @param {string} message
 * @returns {Promise<'chat'|'bot'|null>}
 */
export function sayReply(agent, say, to, message) {
    return run(agent, REPLY, say, to, message);
}
