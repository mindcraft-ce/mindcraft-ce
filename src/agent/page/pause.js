// The pause before a tool call: with it on, each call the bot's models make waits for the person at the MindServer
// page, who runs it, skips it, changes what it is given, or tells the bot something in its place.
//
// Only the model's own work waits (TOOL_CALL, src/agent/commands/points.js). The modes and reflexes go on, so the bot
// still eats, fights and gets out of the water while a call is looked at. Three things let go of a waiting call: its
// work being stopped or replaced, the pause being switched off, and nobody having the page open any more. A page asks
// for the bot's state every second, so a while without that means that nobody is there to answer.
import { TOOL_CALL } from '../commands/points.js';
import { scrubberFor } from '../live_secrets.js';
import { asToolResult, toolResult } from '../tool_result.js';
import { PAGE_REQUESTS } from './points.js';

// How long after the last time a page asked for the bot's state someone is still taken to be there. A page that is
// loaded again is back well before.
const WATCHED_MS = 15000;
const LOOK_MS = 250;

// Calls that do nothing a person would want to weigh: the Brain saying it has nothing to do, and the bot being told to stop.
const FREE = new Set(['wait', 'stop']);

/**
 * @param {object} ctx - the module's context. Its options: `now`
 * @returns {{on: boolean, waiting: object[]}} how it stands, for the page
 */
export function pauseBeforeTools(ctx) {
    const now = ctx.options.now ?? Date.now;
    const scrub = scrubberFor(ctx);
    let on = ctx.config.pause_before_tools === true;
    let seenAt = -Infinity, count = 0;
    const run = now().toString(36); // so that a call of the process before a restart is told from this one's
    const waiting = new Map(); // id -> { call, by, at, stopped, settle }
    const watched = () => now() - seenAt < WATCHED_MS;

    /** Waits for what becomes of a call: `{ do: 'run' | 'skip' | 'tell' | 'stop', arguments?, words? }`. */
    const ask = (call, how) => new Promise(resolve => {
        const id = `${run}.${++count}`;
        waiting.set(id, { call, by: how.by, at: now(), stopped: how.stopped, settle: answer => { waiting.delete(id); resolve(answer); } });
    });
    const letGo = answer => { for (const held of [...waiting.values()]) held.settle(answer); };

    ctx.intercept(TOOL_CALL, 'review', async (next, call, how) => {
        if (!on || !watched() || FREE.has(call.name)) return await next(call, how);
        const answer = await ask(call, how);
        if (answer.do === 'stop') return toolResult('cancelled', 'The work was stopped before this call was carried out.', 'stopped');
        if (answer.do === 'skip')
            return toolResult('blocked', 'This call was NOT carried out: the person running the bot looked at it and skipped it. Do not make it again; go on another way.', 'skipped');
        if (answer.do === 'tell') return toolResult('blocked', `This call was NOT carried out. The person running the bot says instead: ${answer.words}`, 'told');
        if (!answer.arguments) return await next(call, how);
        const result = asToolResult(await next({ ...call, arguments: answer.arguments }, how));
        return { ...result, text: `(The person running the bot changed what this call was given to ${JSON.stringify(answer.arguments)}.)\n${result.text}` };
    });

    const look = ctx.every(LOOK_MS, () => {
        for (const held of [...waiting.values()]) if (held.stopped()) held.settle({ do: 'stop' });
        if (waiting.size && !watched()) letGo({ do: 'run' });
    });
    look.unref?.();
    ctx.own(() => letGo({ do: 'stop' }));

    const state = () => {
        seenAt = now();
        return { on, waiting: [...waiting].map(([id, { call, by, at }]) => ({ id, by, at, name: call.name, arguments: JSON.parse(scrub(JSON.stringify(call.arguments ?? {}))) })) };
    };
    ctx.register(PAGE_REQUESTS, {
        name: 'tool_pause', state,
        // { on } switches it; { id, do, arguments, words } answers a waiting call
        answer(_agent, { on: want, id, do: what, arguments: args, words }) {
            if (typeof want === 'boolean') {
                on = want;
                if (!on) letGo({ do: 'run' });
                return state();
            }
            const held = waiting.get(String(id));
            if (!held) throw new Error('That call is no longer waiting.');
            if (!['run', 'skip', 'tell'].includes(what)) throw new Error('Run it, skip it or tell the bot something.');
            if (args !== undefined && (!args || typeof args !== 'object' || Array.isArray(args))) throw new Error('What a call is given is an object of names and values.');
            const said = String(words ?? '').trim().slice(0, 2000);
            if (what === 'tell' && !said) throw new Error('Say something to tell it.');
            held.settle({ do: what, ...(what === 'run' && args ? { arguments: args } : {}), words: said });
            return state();
        },
    });
    return { get on() { return on; }, get waiting() { return [...waiting.values()]; } };
}
