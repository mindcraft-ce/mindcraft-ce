// What the MindServer page may ask of a bot (docs/framework.md).
import { defineRegistry, kernelOf } from '../framework/index.js';

const added = new WeakMap(); // kernel -> its requests by name

/**
 * The requests the page can make: `ctx.register(PAGE_REQUESTS, { name, answer, state })`. `answer(agent, args)` is called with
 * whatever the page sent, which it checks, and answers (or promises) data for the page; what it throws is told
 * there as the reason. Whoever may use the page may ask, and nobody else. `state(agent)`, when there is something to
 * show without being asked, answers small plain data that goes with the bot's state every second a page is open.
 *
 * The page asks with `ask-bot` (src/mindcraft/mindserver.js), and is told in the bot's state which requests there are,
 * so it shows a section only for a module that is on.
 */
export const PAGE_REQUESTS = defineRegistry({
    name: 'page_requests', about: 'What the MindServer page may ask of the bot',
    put({ kernel }, { name, answer, state = null }) {
        if (typeof answer !== 'function') throw new TypeError(`The page's request ${name} needs an answer function`);
        const requests = added.get(kernel) ?? new Map();
        if (requests.has(name)) throw new Error(`The page has a request named ${name} already`);
        requests.set(name, { answer, state });
        added.set(kernel, requests);
        return () => requests.delete(name);
    },
});

const requestsOf = agent => added.get(kernelOf(agent)) ?? new Map();

/** What one request has to show now, or null. One that throws shows nothing, and is told of once: the rest of the card goes on. */
function shownBy(agent, name, request) {
    try { return request.state?.(agent) ?? null; }
    catch (error) {
        if (!request.failed) console.warn(`The page can't show ${name}:`, error?.message ?? error);
        request.failed = true;
        return null;
    }
}

/** The requests this agent answers, by name, each with what it has to show now (null when nothing). */
export const pageStateOf = agent => Object.fromEntries([...requestsOf(agent)].map(([name, request]) => [name, shownBy(agent, name, request)]));

/**
 * Answers one request of the page's.
 * @param {object|null} agent
 * @param {string} name
 * @param {any} args
 * @returns {Promise<{result: any}|{error: string}>} never rejects
 */
export async function answerPage(agent, name, args) {
    try {
        const request = agent && requestsOf(agent).get(name);
        if (!request) return { error: 'This bot has no answer to that.' };
        return { result: (await request.answer(agent, args ?? {})) ?? null };
    } catch (error) { return { error: error?.message ?? String(error) }; }
}
