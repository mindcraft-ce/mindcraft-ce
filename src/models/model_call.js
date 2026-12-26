// Runs MODEL_CALL (points.js) for the code that sends the requests: the prompter and the usage meter.
import { run } from '../agent/framework/index.js';
import { MODEL_CALL } from './points.js';

/** What a request is when every interceptor has passed it on: it is sent. One function, so its runner is kept. */
const SEND = (request, send) => send();

/**
 * Sends one request to a model through MODEL_CALL. With no kernel (a model used by itself) it is `send()`.
 * @param {object|null} agent - the agent asking
 * @param {object} request - what is asked (points.js, MODEL_CALL)
 * @param {() => Promise<any>} send - sends it, and answers what the model answered
 * @returns {Promise<any>}
 */
export function callModel(agent, request, send) {
    return run(agent, MODEL_CALL, SEND, request, send);
}
