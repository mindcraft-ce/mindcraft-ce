// The live log: what the bot does, line by line as it happens, for the MindServer page and `node main.js logs`
// (docs/mindserver-page.md).
//
// It only listens. What the models call and what came of it is heard at TOOL_CALL, what they said at MODEL_CALL,
// what is said to the bot and by it at MESSAGE and REPLY, and the rest as facts (docs/framework.md): stops, jobs that
// ended, goals, what a mode says. The bot keeps no log itself. Each line goes to the MindServer as it is made, which
// keeps the last few hundred (src/mindcraft/bot_logs.js), so they are there when the page is opened, and after the
// bot has stopped.
import { defineModule } from '../framework/index.js';
import { MODEL_CALL } from '../../models/points.js';
import { withoutThinking } from '../../models/thinking.js';
import { chatText } from '../agents/structured.js';
import { ACTION } from '../action/points.js';
import { TOOL_CALL } from '../commands/points.js';
import { scrubberFor } from '../live_secrets.js';
import { serverProxy } from '../mindserver_proxy.js';
import { modeSayingsOf, turnOfMode } from '../modes.js';
import { asToolResult, toolResult } from '../tool_result.js';
import { originOf } from '../turn/origin.js';
import { MESSAGE, REPLY, TURN } from '../turn/points.js';

// The most of any one text that a line holds. The whole of it is in the history and the bot's output.
const MAX_TEXT = 1500;
const MAX_ARGUMENT = 400;

// The roles whose words are part of what the bot is doing. The others' (a summary, a picture) are told only when they fail.
const THINKERS = new Set(['brain', 'task', 'conversation']);

export default defineModule({
    name: 'live_log',
    about: 'Tells the MindServer page what the bot does, as it happens',
    enabled: config => config.live_log === true,
    settings: ['live_log'],
    setup,
});

/** Makes the lines: each has an `id` of its own, and a line sent again under its id takes the first one's place. */
export class Lines {
    /**
     * @param {object} options
     * @param {(line: object) => void} options.send
     * @param {(text: string) => string} [options.clean] - takes out what must not be shown
     * @param {() => number} [options.now]
     */
    constructor({ send, clean = text => text, now = Date.now }) {
        this.send = send;
        this.clean = clean;
        this.now = now;
        this.run = now().toString(36);
        this.count = 0;
    }

    text(value, most = MAX_TEXT) {
        const text = this.clean(String(value ?? '')).trim();
        return text.length > most ? `${text.slice(0, most)}…` : text;
    }

    /** A call's arguments, each cut to what a line has room for. */
    arguments(args) {
        return Object.fromEntries(Object.entries(args ?? {}).map(([name, value]) =>
            [name, typeof value === 'number' || typeof value === 'boolean' ? value : this.text(typeof value === 'string' ? value : JSON.stringify(value), MAX_ARGUMENT)]));
    }

    /** Sends a new line and answers it, to be changed and sent again with `again`. */
    add(type, fields = {}) {
        const line = { id: `${this.run}.${++this.count}`, at: this.now(), type, ...fields };
        this.again(line);
        return line;
    }

    again(line) {
        try { this.send(line); } catch (error) { console.warn('[live log] a line was not sent:', error?.message ?? error); }
    }
}

function setup(ctx) {
    const { agent } = ctx;
    const lines = new Lines({
        send: ctx.options.send ?? (line => serverProxy.tellLog(line)),
        clean: scrubberFor(ctx),
    });
    lines.add('start', { text: agent.joined ? 'The live log was switched on.' : 'The bot started.' });
    watchTools(ctx, lines);
    watchModels(ctx, lines);
    watchWords(ctx, lines);
    watchWork(ctx, lines);
    ctx.listen(ctx.bot, 'death', () => lines.add('death', { text: 'The bot died.' }));
    ctx.at('end', (_ctx, { reason = null } = {}) => { lines.add('end', { text: lines.text(reason || 'The bot stopped.') }); });
    return { lines };
}

/** The result of a tool of the Brain's, which says that it failed by throwing: its words may hold any. */
const brainResult = result => (result === false ? toolResult('cancelled', 'The work was stopped.') : typeof result === 'object' && result ? result : toolResult('ok', result));

// Each call of the model's: a line as it begins, and the same line with its result.
function watchTools(ctx, lines) {
    const { agent } = ctx;
    const carried = new Set(); // the ids of calls told here whose result is still to go to the model
    ctx.intercept(TOOL_CALL, 'record', async (next, call, how) => {
        const line = lines.add('tool', { by: how.by, name: call.name, args: lines.arguments(call.arguments), status: 'running' });
        if (call.id) carried.add(call.id);
        const ended = result => {
            const { status, text } = asToolResult(result);
            lines.again(Object.assign(line, { status, text: lines.text(text), ms: lines.now() - line.at }));
        };
        try {
            const result = await next(call, how);
            ended(how.by === 'brain' ? brainResult(result) : result);
            return result;
        } catch (error) {
            ended({ status: 'failed', text: error?.message ?? String(error) });
            throw error;
        }
    });
    // A call that was never carried out (skipped, over a limit, made after a stop) has only its result, and so do the
    // tools a job is ended with.
    const ended = (call, status, text, by) => {
        if (carried.delete(call.id)) return;
        lines.add('tool', { by, name: call.name, args: lines.arguments(call.arguments), status, text: lines.text(text) });
    };
    const events = agent.agentSystem?.events;
    if (!events) return;
    ctx.listen(events, 'tool_end', ({ call, result }) => ended(call, result.status, result.text, 'task'));
    ctx.listen(events, 'brain_tool', ({ call, result, status }) => ended(call, status, result, 'brain'));
}

/** What woke the Brain, when nobody spoke to it, from the turn it is asked with; or null. */
export function wakeIn(messages) {
    const last = messages?.findLast?.(turn => turn.role === 'user' && typeof turn.content === 'string')?.content ?? '';
    const found = last.match(/^[^:\n]*: \[Supervision event\] ([\s\S]*)$/)?.[1];
    if (!found) return null;
    const goals = found.lastIndexOf('\nGoals:\n');
    return goals < 0 ? found : found.slice(0, goals);
}

// What the models said beside the tools they called, and each request that failed.
function watchModels(ctx, lines) {
    ctx.intercept(MODEL_CALL, 'record', async (next, request, send) => {
        const role = request?.role ?? 'text';
        const wake = role === 'brain' ? wakeIn(request.messages) : null;
        if (wake) lines.add('wake', { text: lines.text(wake) });
        const began = lines.now();
        try {
            const reply = await next(request, send);
            // Words beside a call are what it was thinking. Words alone are its answer, which has a line of its own once
            // it is said; only the Task's go to nobody.
            const [said, calls] = Array.isArray(reply) ? reply : [reply, []];
            const thought = THINKERS.has(role) && typeof said === 'string' && (role === 'task' || calls?.length > 0);
            const text = thought ? chatText(withoutThinking(said)) : '';
            if (text) lines.add('thought', { by: role, text: lines.text(text), ms: lines.now() - began });
            return reply;
        } catch (error) {
            const text = error?.message ?? String(error);
            if (text !== 'Request cancelled') lines.add('error', { by: role, text: lines.text(`The request to the model failed: ${text}`), ms: lines.now() - began });
            throw error;
        }
    });
}

// What is said to the bot, what is run on it, and what it says.
function watchWords(ctx, lines) {
    const { agent } = ctx;
    ctx.observe(MESSAGE, ({ args: [source, message] }) => {
        if (!source || !message || source === agent.name) return;
        lines.add('heard', { from: originOf(agent, source) === 'system' ? null : source, text: lines.text(message) });
    });
    ctx.intercept(TURN, 'turn', (next, source, command, ...rest) => {
        // a command that was run on the bot is a turn with what carries it out in place of a message's limits
        if (typeof rest[0] === 'function' && typeof command === 'string' && command.startsWith('!'))
            lines.add('ran', { from: source, text: lines.text(command) });
        return next(source, command, ...rest);
    });
    ctx.observe(REPLY, ({ args: [to, message], result }) => {
        if (result === 'chat' || result === 'bot') lines.add('said', { to: result === 'bot' ? to : null, text: lines.text(message) });
    });
    const modes = agent.bot?.modes;
    if (!modes || typeof modes !== 'object') return;
    // What a mode does unasked: what it says of it, or its name when it acted and said nothing in the same turn.
    ctx.listen(modeSayingsOf(modes), 'said', ({ message }) => lines.add('mode', { text: lines.text(message) }));
    ctx.intercept(ACTION, 'guard', async (next, label, ...rest) => {
        const result = await next(label, ...rest);
        if (typeof label === 'string' && label.startsWith('mode:') && !turnOfMode()?.spoke) lines.add('mode', { text: label.slice(5).replaceAll('_', ' ') });
        return result;
    });
}

// The work itself: a job that ended, a stop from outside, a goal.
function watchWork(ctx, lines) {
    const events = ctx.agent.agentSystem?.events;
    if (!events) return;
    ctx.listen(events, 'directive', ({ previous, last }) => {
        if (!previous) return;
        const known = last?.id === previous.id ? last : null;
        const outcome = known?.outcome ?? 'stopped';
        const why = known?.error ?? known?.result?.chat_response ?? '';
        lines.add('job', { status: outcome, text: lines.text(`${previous.objective}${why ? `\n${why}` : ''}`) });
    });
    ctx.listen(events, 'interrupt', ({ what }) => lines.add('stop', { text: lines.text(what) }));
    ctx.listen(events, 'goal', ({ op, name, error }) => lines.add('goal', {
        text: lines.text(op === 'add' ? `New goal: ${name}` : op === 'remove' ? `Goal removed: ${name}` : error ? `Goal not complete yet: ${error}` : `Goal complete: ${name}`),
    }));
}
