import { AsyncLocalStorage } from 'node:async_hooks';

export const STOPPED = 0;
export const ACTIVE = 1;
export const PAUSED = 2;
const STALL_BACKOFF_MS = [2000, 10000, 30000, 60000];

export class SelfPrompter {
    #loopContext = new AsyncLocalStorage();
    #activeLoop = null;
    #loopPromise = null;
    #pausePromise = null;
    #generation = 0;
    #cooldownTimer = null;
    #resolveCooldown = null;

    constructor(agent) {
        this.agent = agent;
        this.state = STOPPED;
        this.loop_active = false;
        this.interrupt = false;
        this.prompt = '';
        this.idle_time = 0;
        this.cooldown = 2000;
        this.stallBackoff = STALL_BACKOFF_MS;
        this.stallCount = 0;
        this.stallNote = '';
    }

    #resetStall() {
        this.stallCount = 0;
        this.stallNote = '';
    }

    #stallDelay() {
        const delays = Array.isArray(this.stallBackoff) && this.stallBackoff.length ? this.stallBackoff : STALL_BACKOFF_MS;
        const index = Math.min(Math.max(0, this.stallCount - 1), delays.length - 1);
        return delays[index];
    }

    #progressInstruction() {
        if (this.agent.prompter?.use_brain)
            return 'Use the Brain supervision tools to assign or complete work toward the goal, or tell the player what is blocking you.';
        if (this.agent.prompter?.use_tools)
            return 'Use a tool to make progress toward the goal, or call endGoal if the goal is complete.';
        return 'Respond with !commandName to make progress toward the goal, or use !endGoal if the goal is complete.';
    }

    #stallNote(kind, progressed) {
        if (progressed)
            return 'Your previous attempt made some progress before stalling. Continue from where you left off with a different concrete next step.';
        const reason = kind === 'cycle'
            ? 'you repeated a cycle of tool calls'
            : kind === 'no_progress'
                ? 'you made several tool calls without making progress'
                : 'you repeated the same tool call without progress';
        return `Your previous attempt stalled because ${reason}. Do not repeat that approach; choose a different concrete step toward the goal, or report what is blocking you.`;
    }

    #promptMessage() {
        const base = this.agent.prompter?.use_brain
            ? `You are self-prompting with the goal: '${this.prompt}'. Use the Brain supervision tools to make progress toward the goal.`
            : this.agent.prompter?.use_tools
                ? `You are self-prompting with the goal: '${this.prompt}'. Use the available native tools to make progress toward the goal; call endGoal when the goal is complete.`
                : `You are self-prompting with the goal: '${this.prompt}'. Your next response MUST contain a command with this syntax: !commandName.`;
        return this.stallNote ? `${base}\n${this.stallNote}\nRespond:` : `${base} Respond:`;
    }

    #noActionNote() {
        return `Your previous attempt made no progress because you replied without taking an action. ${this.#progressInstruction()}`;
    }

    #noProgressNote() {
        return `Your previous attempt used tools without making progress. Do not repeat that approach; ${this.#progressInstruction()}`;
    }

    #failedNote(outcome) {
        const reason = outcome?.cancelled ? 'was interrupted' : 'failed before completing';
        return `Your previous attempt ${reason}. Try again, or report what is blocking the goal.`;
    }

    #clearCooldown() {
        if (this.#cooldownTimer !== null) {
            clearTimeout(this.#cooldownTimer);
            this.#cooldownTimer = null;
        }
        if (this.#resolveCooldown) {
            const resolve = this.#resolveCooldown;
            this.#resolveCooldown = null;
            resolve();
        }
    }

    #waitCooldown(delay = this.cooldown) {
        this.#clearCooldown();
        if (this.interrupt || this.state !== ACTIVE) {
            return Promise.resolve();
        }
        return new Promise(resolve => {
            this.#resolveCooldown = resolve;
            this.#cooldownTimer = setTimeout(() => {
                this.#cooldownTimer = null;
                this.#resolveCooldown = null;
                resolve();
            }, Math.max(0, delay));
        });
    }

    start(prompt) {
        console.log('Self-prompting started.');
        if (!prompt) {
            if (!this.prompt)
                return 'No prompt specified. Ignoring request.';
            prompt = this.prompt;
        }
        this.#generation++;
        this.#pausePromise = null;
        this.state = ACTIVE;
        this.prompt = prompt;
        this.idle_time = 0;
        this.#resetStall();
        this.startLoop().catch(error => {
            console.error('Self-prompt loop failed:', error);
        });
    }

    isActive() {
        return this.state === ACTIVE;
    }

    isStopped() {
        return this.state === STOPPED;
    }

    isPaused() {
        return this.state === PAUSED;
    }

    async handleLoad(prompt, state) {
        if (state == undefined)
            state = STOPPED;
        if (state !== STOPPED && !prompt)
            throw new Error('No prompt loaded when self-prompting is active');
        this.state = state;
        this.prompt = prompt;
        if (state === ACTIVE) {
            await this.start(prompt);
        }
    }

    setPromptPaused(prompt) {
        this.#generation++;
        this.#pausePromise = null;
        this.prompt = prompt;
        this.state = PAUSED;
        this.idle_time = 0;
        this.#resetStall();
        this.stopLoop().catch(error => {
            console.error('Failed to stop self-prompt loop:', error);
        });
    }

    async startLoop() {
        if (this.loop_active) {
            if (!this.interrupt) {
                console.warn('Self-prompt loop is already active. Ignoring request.');
                return;
            }
            await this.#loopPromise;
        }
        if (this.state !== ACTIVE || this.#pausePromise || this.loop_active) {
            return;
        }
        console.log('starting self-prompt loop');
        this.loop_active = true;
        this.interrupt = false;
        const loopToken = Symbol('self-prompt-loop');
        this.#activeLoop = loopToken;
        let resolveLoop;
        const loopPromise = new Promise(resolve => {
            resolveLoop = resolve;
        });
        this.#loopPromise = loopPromise;

        try {
            while (!this.interrupt && this.state === ACTIVE) {
                const msg = this.#promptMessage();
                let turnOutcome = null;
                let used_command = await this.#loopContext.run(loopToken, () =>
                    this.agent.handleMessage('system', msg, -1, result => { turnOutcome = result; })
                );
                if (this.interrupt || this.state !== ACTIVE) {
                    break;
                }
                if (turnOutcome?.stalled) {
                    const progressed = Boolean(turnOutcome.progressed);
                    this.stallCount++;
                    this.stallNote = this.#stallNote(turnOutcome.stallKind, progressed);
                    await this.#waitCooldown(Math.max(this.cooldown, this.#stallDelay()));
                    continue;
                }
                if (turnOutcome?.failed) {
                    this.stallCount++;
                    this.stallNote = this.#failedNote(turnOutcome);
                    await this.#waitCooldown(Math.max(this.cooldown, this.#stallDelay()));
                    continue;
                }
                if (!used_command) {
                    this.stallCount++;
                    this.stallNote = this.#noActionNote();
                    await this.#waitCooldown(Math.max(this.cooldown, this.#stallDelay()));
                    continue;
                }
                const progressed = turnOutcome === null ? true : turnOutcome.progressed !== false;
                if (!progressed) {
                    this.stallCount++;
                    this.stallNote = this.#noProgressNote();
                    await this.#waitCooldown(Math.max(this.cooldown, this.#stallDelay()));
                    continue;
                }
                this.#resetStall();
                await this.#waitCooldown();
            }
        } finally {
            console.log('self prompt loop stopped');
            this.#clearCooldown();
            if (this.#activeLoop === loopToken) {
                this.#activeLoop = null;
            }
            this.loop_active = false;
            this.interrupt = false;
            if (this.#loopPromise === loopPromise) {
                this.#loopPromise = null;
            }
            resolveLoop();
        }
    }

    update(delta) {
        // automatically restarts loop
        if (this.state === ACTIVE && !this.loop_active && !this.interrupt && !this.#pausePromise) {
            if (this.agent.isIdle())
                this.idle_time += delta;
            else
                this.idle_time = 0;

            if (this.idle_time >= this.cooldown) {
                console.log('Restarting self-prompting...');
                this.idle_time = 0;
                this.startLoop().catch(error => {
                    console.error('Self-prompt loop failed:', error);
                });
            }
        }
        else {
            this.idle_time = 0;
        }
    }

    async stopLoop() {
        // you can call this without await if you don't need to wait for it to finish
        if (!this.loop_active) {
            this.interrupt = false;
            return;
        }
        if (!this.interrupt) {
            console.log('stopping self-prompt loop');
            this.interrupt = true;
            this.#clearCooldown();
        }
        if (this.#activeLoop && this.#loopContext.getStore() === this.#activeLoop) {
            return;
        }
        await this.#loopPromise;
    }

    async stop(stop_action = true) {
        const generation = ++this.#generation;
        this.#pausePromise = null;
        this.state = STOPPED;
        this.idle_time = 0;
        this.#resetStall();
        const loopStopped = this.stopLoop();
        try {
            if (stop_action)
                await this.agent.actions.stop();
        } finally {
            await loopStopped;
        }
        if (this.#generation === generation)
            this.state = STOPPED;
    }

    async pause() {
        if (this.#pausePromise) {
            await this.#pausePromise;
            await this.stopLoop();
            return;
        }
        const generation = ++this.#generation;
        this.idle_time = 0;
        let promise;
        promise = (async () => {
            try {
                const loopStopped = this.stopLoop();
                try {
                    await this.agent.actions.stop();
                } finally {
                    await loopStopped;
                }
                if (this.#generation === generation)
                    this.state = PAUSED;
            } finally {
                if (this.#pausePromise === promise)
                    this.#pausePromise = null;
            }
        })();
        this.#pausePromise = promise;
        await promise;
    }

    shouldInterrupt(is_self_prompt) { // to be called from handleMessage
        if (!is_self_prompt)
            return false;
        const loopToken = this.#loopContext.getStore();
        if (loopToken)
            return loopToken !== this.#activeLoop || this.interrupt;
        return !this.#activeLoop && this.interrupt;
    }

    handleUserPromptedCmd(is_self_prompt, is_action) {
        // if a user messages and the bot responds with an action, stop the self-prompt loop
        if (!is_self_prompt && is_action) {
            this.stopLoop().catch(error => {
                console.error('Failed to stop self-prompt loop:', error);
            });
            // this stops it from responding from the handlemessage loop and the self-prompt loop at the same time
        }
    }
}