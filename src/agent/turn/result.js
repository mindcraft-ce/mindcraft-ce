// Where a result becomes something the model reads.
import { run } from '../framework/index.js';
import { RESULT } from './points.js';

const asIs = text => text;

/**
 * A result's words with lines added under them, for a module that stands in `RESULT`. A result with no words
 * (an action that had nothing to say) becomes the lines alone.
 * @param {string} text
 * @param {string[]} lines
 * @returns {string}
 */
export const withLines = (text, lines) => (text === '' ? lines : [text, ...lines]).join('\n');

/**
 * A result as the model reads it: its words, with what the agent's modules add in passing (the `RESULT`
 * pipeline, points.js). Call it where the result is handed to the model, once, and not for a result nobody
 * reads: what is told once is told here.
 * @param {object} agent
 * @param {string|{text: string, message?: string}|any} result - a command's words, or a tool result
 *   (src/agent/tool_result.js). Anything else comes back as it is
 * @returns {typeof result} the same kind of thing, with its words added to
 */
export function readByModel(agent, result) {
    if (typeof result === 'string') return run(agent, RESULT, asIs, result);
    if (!result || typeof result !== 'object' || typeof result.text !== 'string') return result;
    const text = run(agent, RESULT, asIs, result.text);
    if (text === result.text) return result;
    return { ...result, text, ...(result.message === result.text ? { message: text } : {}) };
}
