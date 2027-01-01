import { withAction, withoutAction, releaseAction } from './action_context.js';
import { ProgressTracker } from './progress.js';
import { toolResult } from './tool_result.js';
import { run } from './framework/index.js';
import { ACTION } from './action/points.js';
import { selfPrompterOf } from './self_prompting/points.js';

/** What a stopped action's result says of what starts in its place: a mode, with what it says of it (`why`), or a command. */
function stoppedFor(label, why) {
    const name = label.replace(/^\w+:/, '');
    if (!label.startsWith('mode:')) return `Stopped to do ${name} instead.`;
    return `Stopped by ${name}${why ? `: ${why}` : '.'}`;
}

export class ActionManager {
    constructor(agent) {
        this.agent = agent;
        this.executing = false;
        this.currentActionLabel = '';
        this.currentActionFn = null;
        this.resume_func = null;
        this.resume_name = '';
        this.resumeVersion = 0;
        this.owner = null;
        this.sequence = 0;
        this.startQueue = Promise.resolve();
        // Explicit stops so far. A start asked for before the latest one comes back cancelled: the
        // stop was meant for it too, though it hadn't begun yet.
        this.stopCount = 0;
        this.progress = new ProgressTracker();
        // Set (to any truthy value) while the running action handles its own stuck recovery: the
        // `unstuck` mode stands aside. Whoever sets it clears it when the action ends or hands back.
        this.handlesStuck = null;
        // Actions that asked to start and have not taken over yet. A mode does not cut in while one waits.
        this.waiting = 0;
        // The mode whose action a command waits on to finish before it takes over, while it waits (see
        // _waitForModes); null otherwise. The modes ranked above it still run and may cut in ahead of the command.
        this.waitingOn = null;
        // Mode starts under way that cut in ahead of a waiting command.
        this.cuttingIn = 0;
        // What waits for a moment with no action running (betweenActions).
        this.between = [];
    }
    /**
     * True while an action has asked to start and has not taken over yet, or a stop is under way. The bot is
     * not idle then, modes hold back, and a mode that ends does not prompt the model about the action it
     * interrupted: the model's next action is already on its way.
     */
    get waitingToStart() {
        return this.waiting > 0;
    }
    async _waitForModes(label, cancelledBeforeStart = () => false) {
        if (label.startsWith('mode:')) return;
        const bot = this.agent.bot;
        const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
        const is_combat = label === 'action:attack' || label === 'action:attackPlayer';
        // do not drop the shield mid-creeper-fuse or cut off an active self-defense action mid-fight/retreat
        // (z1) a fight is a fight whichever of the three modes it runs as (combat.js)
        const fighting = () => this.executing && !!bot?.in_combat && ['mode:aggression', 'mode:self_defense', 'mode:self_preservation'].includes(this.currentActionLabel);
        // a mode ranked above the one waited on that cut in ahead of the command, starting or running
        const cutIn = () => this.cuttingIn > 0 || (this.executing && !!this.owner?.cutIn);
        // What the command waits on now, as {mode, limit}, or null when it can go ahead.
        const awaited = () => {
            // a command does not cut in on the bot saving its own life. self_preservation only runs to get to
            // air, out of lava or fire, or away at low health, and a command that ended it was taking the place of
            // the swim to air every few seconds: the bot drowned with both of them unfinished. The command
            // waits for it, for twelve seconds at most
            if (this.executing && this.currentActionLabel === 'mode:self_preservation' && !bot?.in_combat)
                return {mode: 'self_preservation', limit: 12000};
            // an attack command takes over a fight at once, unless the bot is holding up its shield to a creeper
            if (fighting() && !bot?.interrupt_code && (!is_combat || bot?.shielding_creeper))
                return {mode: this.currentActionLabel.slice('mode:'.length), limit: is_combat ? 2500 : 8000};
            // a mode that cut in ahead of the command is waited for within the same wait
            if (this.waitingOn && cutIn()) return {mode: this.waitingOn, limit: null};
            return null;
        };
        // The limit counts from when the command began to wait on that mode. Only modes ranked above it can start
        // during the wait, so the mode waited on only ever moves up the list, and the wait as a whole is bounded.
        let deadline = 0;
        try {
            for (let on = awaited(); on && !cancelledBeforeStart(); on = awaited()) {
                if (on.mode !== this.waitingOn) {
                    this.waitingOn = on.mode;
                    deadline = Date.now() + on.limit;
                }
                if (Date.now() >= deadline) break;
                await sleep(100);
            }
        } finally {
            this.waitingOn = null;
        }
    }
    reportProgress(message) {
        this.progress.report(message);
        this.agent.bot.emit('action_progress', {action: this.currentActionLabel, message});
    }

    attachSkillProgress(bot = this.agent.bot) {
        if (!bot?.on) return () => {};
        const listener = ({message} = {}) => {
            if (typeof message === 'string' && message) this.reportProgress(message);
        };
        bot.on('skill_progress', listener);
        return () => bot.off?.('skill_progress', listener);
    }
    /**
     * Does `work` at a moment when no action is running and none is about to start:
     * now, or as soon as the action under way has ended, before anyone hears that the bot is idle. An action that is
     * taken up again by itself, such as an endless follow, may never end, so that one is stopped for it, as a mode
     * stops one, and goes on after it. Another that goes on and on is waited for `within` milliseconds: the work is
     * done in the middle of it then.
     * @param {() => any} work - done at once, not async
     * @param {{within?: number, signal?: AbortSignal}} [options] - `signal` gives the wait up: the work is not done, and
     *   the promise rejects with the signal's reason
     * @returns {Promise<any>} what it returned
     */
    async betweenActions(work, { within = 60000, signal } = {}) {
        signal?.throwIfAborted();
        if (!this.executing && !this.waitingToStart) return work();
        const done = new Promise((resolve, reject) => {
            const leave = () => { this.between = this.between.filter(other => other !== due); };
            const giveUp = () => { clearTimeout(timer); leave(); reject(signal.reason); };
            const due = () => {
                clearTimeout(timer);
                signal?.removeEventListener('abort', giveUp);
                try { resolve(work()); } catch (error) { reject(error); }
            };
            const timer = setTimeout(() => { leave(); due(); }, within);
            signal?.addEventListener('abort', giveUp, { once: true });
            this.between.push(due);
        });
        if (this.executing && !this.waitingToStart && this.resume_func && this.resume_func === this.currentActionFn) {
            await this._stopCurrent();
            if (!this.executing && !this.waitingToStart) this.agent.bot.emit('idle');
        }
        return done;
    }
    /** Does what waits for a moment between actions, when this is one. */
    _makeRoom() {
        if (this.executing || this.waitingToStart) return;
        for (const work of this.between.splice(0)) work();
    }
    resumeAction() {
        if (!this.resume_func || this.executing || selfPrompterOf(this.agent).isActive()) return Promise.resolve({success: false});
        return this.runAction(this.resume_name, this.resume_func, {timeout: this.resume_timeout, resume: true});
    }
    /**
     * Runs an action once the one before it has been stopped.
     * @param {string} label - 'action:<command>' for a command, 'mode:<name>' for a mode.
     * @param {() => Promise<any>} fn - the action.
     * @param {{timeout?: number, resume?: boolean, cutIn?: boolean, why?: string}} options - timeout in minutes (0 or less
     *   for none); resume to run it again when the bot is idle; cutIn for a mode ranked above the one a waiting command
     *   waits on, which starts ahead of that command instead of after it; why: what a mode says of what it does, for the
     *   result of the action it stops.
     *
     * Every action runs through the action pipeline, where the agent's modules stand (action/points.js), over the
     * same base each time, so the pipeline is put together once and not at every action.
     */
    runAction(label, fn, options) {
        this._actionBase ??= (...args) => this._runAction(...args);
        return run(this.agent, ACTION, this._actionBase, label, fn, options);
    }
    async _runAction(label, fn, {timeout = 10, resume = false, cutIn = false, why = ''} = {}) {
        if (resume) {
            this.resume_func = fn;
            this.resume_name = label;
            this.resume_timeout = timeout;
            this.resumeVersion++;
        }
        const resumeVersion = this.resumeVersion;
        const stopsWhenAsked = this.stopCount;
        const cancelledBeforeStart = () => this.stopCount !== stopsWhenAsked ||
            (resume && this.resumeVersion !== resumeVersion);
        // A command that waits on a mode holds the start queue only to let that mode finish. A mode ranked above it
        // goes ahead of the command, as it would cut in on the mode itself, and the command goes on waiting.
        const cuts_in = cutIn && this.waitingOn !== null && label.startsWith('mode:');
        let release = () => {};
        const previous = cuts_in ? Promise.resolve() : this.startQueue;
        if (!cuts_in) this.startQueue = new Promise(resolve => { release = resolve; });
        this.waiting++;
        if (cuts_in) this.cuttingIn++;
        let owner;
        try {
            await previous;
            try {
                if (cancelledBeforeStart()) return this._cancelledBeforeStart();
                await this._waitForModes(label, cancelledBeforeStart);
                if (cancelledBeforeStart()) return this._cancelledBeforeStart();
                await this._stopCurrent(stoppedFor(label, why));
                // A stop that came while this start waited its turn, or while the old action was being
                // stopped, was meant for this one as well.
                if (cancelledBeforeStart()) return this._cancelledBeforeStart();
                // outside any action: this one may be begun from within one that was stopped, whose say is over
                withoutAction(() => this.agent.clearBotLogs());
                const controller = new AbortController();
                // The deadline is kept on the owner as well as in a timer: code that never waits keeps the timer from
                // firing, but it still reads `bot.interrupt_code`, which turns true once the deadline has passed.
                owner = {id: ++this.sequence, bot: this.agent.bot, controller, signal: controller.signal, cleanups:new Set(),
                    deadline: timeout > 0 ? Date.now() + timeout * 60000 : Infinity, cutIn: cuts_in};
                this.owner = owner;
                this.executing = true;
                this.currentActionLabel = label;
                this.currentActionFn = fn;
                this.progress.reset();
            } finally { release(); }
        } finally {
            this.waiting--;
            if (cuts_in) this.cuttingIn--;
            this._makeRoom();
        }
        const timeUp = () => {
            if (this.owner === owner && !owner.signal.aborted) {
                owner.timedout = true;
                owner.controller.abort(Object.assign(new Error(`Action timed out after ${timeout} minutes`), {code: 'timeout'}));
                withoutAction(() => this.agent.requestInterrupt());
            }
        };
        // True when the action ended after its deadline but before its timer could fire; it is timed out all the same.
        const overran = () => !owner.signal.aborted && Date.now() >= owner.deadline;
        const timer = timeout > 0 ? setTimeout(timeUp, timeout * 60000) : null;
        this.agent.bot.emit('action_start', {action: label, id: owner.id});
        let abort;
        try {
            const value = await Promise.race([
                withAction(owner, async () => await fn()),
                new Promise((_, reject) => {
                    abort = () => reject(owner.signal.reason);
                    owner.signal.addEventListener('abort', abort, {once: true});
                    if (owner.signal.aborted) abort();
                }),
            ]);
            if (overran()) { timeUp(); throw owner.signal.reason; }
            // A resumable action that failed is not resumed: idle would run it again at once, and again after
            // that, failing each time.
            if (resume && value === false && this.resumeVersion === resumeVersion) this.cancelResume();
            const output = this.getBotOutputSummary();
            const result = value?.status ? value : toolResult(value === false ? 'failed' : 'ok', output);
            return this._finish(owner, result, output);
        } catch (thrown) {
            if (overran()) timeUp();
            const cancelled = owner.signal.aborted;
            const error = cancelled ? owner.signal.reason : thrown;
            if (!cancelled) {
                if (resume && this.resumeVersion === resumeVersion) this.cancelResume();
                console.error(`Action ${label} failed:`, error?.stack || error);
            }
            // What it had got done when it was stopped is done all the same, and is told with why it was stopped.
            const said = cancelled ? this.getBotOutputSummary().trim() : '';
            const words = (error?.message || String(error)) + (said ? `\nBefore that: ${said}` : '');
            const result = toolResult(cancelled ? (error?.code === 'timeout' ? 'failed' : 'cancelled') : 'failed',
                words, error?.code || (cancelled ? 'interrupted' : 'error'));
            if (!cancelled) withoutAction(() => this.agent.requestInterrupt());
            return this._finish(owner, result, result.text);
        } finally {
            clearTimeout(timer);
            releaseAction(owner);
            owner.signal.removeEventListener('abort', abort);
            if (this.owner === owner) {
                this.executing = false;
                this.owner = null;
                this.currentActionLabel = '';
                this.currentActionFn = null;
                // what the action paused was paused for the action: modes must come back even when it was
                // cancelled or threw (an aborted action does not emit idle)
                this.agent.bot?.modes?.unPauseAll?.();
                this._makeRoom();
                if (!owner.signal.aborted) this.agent.bot.emit('idle');
            }
        }
    }
    _finish(owner, result, output) {
        const text = result.text || output;
        const ended = {...result, text, success: ['ok', 'partial'].includes(result.status), message: text,
            interrupted: owner.signal.aborted, timedout: Boolean(owner.timedout)};
        if (this.owner === owner) this.lastResult = ended;
        this.agent.bot.emit('action_complete', {id: owner.id, result: ended});
        return ended;
    }
    _cancelledBeforeStart() {
        const result = toolResult('cancelled', 'Action cancelled before it started.', 'interrupted');
        return {...result, success: false, message: result.text, interrupted: true, timedout: false};
    }
    /** Stops the current action and anything already asked to start. `why`, when given, is what the stopped action's result says. */
    async stop(why) {
        this.stopCount++;
        // prevent modes from starting a new action during the poll gap while stop() waits for executing to clear
        this.waiting++;
        try {
            await this._stopCurrent(why);
        } finally {
            this.waiting--;
            this._makeRoom();
        }
    }
    async _stopCurrent(why = 'Action cancelled') {
        const owner = this.owner;
        if (!owner) return;
        owner.controller.abort(Object.assign(new Error(why), {code: 'interrupted'}));
        withoutAction(() => this.agent.requestInterrupt());
        releaseAction(owner);
        await new Promise(resolve => setTimeout(resolve, 0));
        if (this.owner === owner) {
            this.owner = null;
            this.executing = false;
            this.currentActionLabel = '';
            this.currentActionFn = null;
            this.agent.bot?.modes?.unPauseAll?.();
        }
    }
    cancelResume() {
        this.resumeVersion++;
        this.resume_func = null;
        this.resume_name = '';
    }
    getBotOutputSummary() {
        let output = String(this.agent.bot.output || '');
        this.agent.bot.output = '';
        if (output.length <= 4000) return output;

        // Collapse runs of lines that differ only in their numbers, like repeated block placements, before
        // shortening the middle; results and errors are logged last, so most of the end is kept.
        const shape = (line) => line.replace(/-?\d+(\.\d+)?/g, '#');
        const lines = output.split('\n');
        const collapsed = [];
        for (let i = 0; i < lines.length;) {
            let end = i;
            while (end + 1 < lines.length && shape(lines[end + 1]) === shape(lines[i])) end++;
            if (end - i >= 3) {
                collapsed.push(lines[i], `(...${end - i - 1} more lines like this...)`, lines[end]);
            } else {
                collapsed.push(...lines.slice(i, end + 1));
            }
            i = end + 1;
        }
        output = collapsed.join('\n');
        return output.length > 4000 ? `${output.slice(0,1500)}\n...\n${output.slice(-2500)}` : output;
    }
}
