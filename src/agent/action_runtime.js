import { withAction, withoutAction, releaseAction } from './action_context.js';
import { ProgressTracker } from './progress.js';
import { toolResult } from './tool_result.js';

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
    }
    reportProgress(message) {
        this.progress.report(message);
        this.agent.bot.emit('action_progress', {action: this.currentActionLabel, message});
    }
    resumeAction() {
        if (!this.resume_func || this.executing || this.agent.self_prompter?.isActive()) return Promise.resolve({success: false});
        return this.runAction(this.resume_name, this.resume_func, {timeout: this.resume_timeout, resume: true});
    }
    async runAction(label, fn, {timeout = 10, resume = false} = {}) {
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
        let release;
        const previous = this.startQueue;
        this.startQueue = new Promise(resolve => { release = resolve; });
        await previous;
        let owner;
        try {
            if (cancelledBeforeStart()) return this._cancelledBeforeStart();
            await this._stopCurrent();
            // A stop that came while this start waited its turn, or while the old action was being
            // stopped, was meant for this one as well.
            if (cancelledBeforeStart()) return this._cancelledBeforeStart();
            this.agent.clearBotLogs();
            const controller = new AbortController();
            // The deadline is kept on the owner as well as in a timer: code that never waits keeps the timer from
            // firing, but it still reads `bot.interrupt_code`, which turns true once the deadline has passed.
            owner = {id: ++this.sequence, bot: this.agent.bot, controller, signal: controller.signal, cleanups:new Set(),
                deadline: timeout > 0 ? Date.now() + timeout * 60000 : Infinity};
            this.owner = owner;
            this.executing = true;
            this.currentActionLabel = label;
            this.currentActionFn = fn;
            this.progress.reset();
        } finally { release(); }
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
            let error = thrown;
            if (overran()) { timeUp(); error = owner.signal.reason; }
            const cancelled = owner.signal.aborted;
            if (!cancelled) {
                if (resume && this.resumeVersion === resumeVersion) this.cancelResume();
                console.error(`Action ${label} failed:`, error?.stack || error);
            }
            const result = toolResult(cancelled ? (error?.code === 'timeout' ? 'failed' : 'cancelled') : 'failed',
                error?.message || String(error), error?.code || (cancelled ? 'interrupted' : 'error'));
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
                if (!owner.signal.aborted) this.agent.bot.emit('idle');
            }
        }
    }
    _finish(owner, result, output) {
        const ended = {...result, success: ['ok', 'partial'].includes(result.status), message: result.text || output,
            interrupted: owner.signal.aborted, timedout: Boolean(owner.timedout)};
        if (this.owner === owner) this.lastResult = ended;
        this.agent.bot.emit('action_complete', {id: owner.id, result: ended});
        return ended;
    }
    _cancelledBeforeStart() {
        const result = toolResult('cancelled', 'Action cancelled before it started.', 'interrupted');
        return {...result, success: false, message: result.text, interrupted: true, timedout: false};
    }
    /** Stops the current action and anything already asked to start. */
    async stop() {
        this.stopCount++;
        await this._stopCurrent();
    }
    async _stopCurrent() {
        const owner = this.owner;
        if (!owner) return;
        owner.controller.abort(Object.assign(new Error('Action cancelled'), {code: 'interrupted'}));
        withoutAction(() => this.agent.requestInterrupt());
        releaseAction(owner);
        await new Promise(resolve => setTimeout(resolve, 0));
        if (this.owner === owner) {
            this.owner = null;
            this.executing = false;
            this.currentActionLabel = '';
            this.currentActionFn = null;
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
