import { spawn } from 'child_process';
import { createWriteStream, mkdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { logoutAgent, startAgentWatchdog } from '../mindcraft/mindserver.js';
import { dirs } from '../mindcraft/sessions.js';

const init_agent_path = fileURLToPath(new URL('./init_agent.js', import.meta.url));

// An agent that keeps crashing is not saved by restarting it forever. Give up after a
// few tries and wait longer between each, so a broken agent stops burning CPU. A process
// that runs steadily resets the budget.
export const MAX_AGENT_RESTART_ATTEMPTS = 5;
const STABLE_AGENT_RUNTIME_MS = 60_000;
const MAX_AGENT_RESTART_DELAY_MS = 10_000;

export function shouldRestartAgent(code, signal) {
    if (signal === 'SIGINT') return false;
    if (signal) return true;
    return code === 1;
}

export function getAgentRestartDelay(attempt) {
    if (!Number.isInteger(attempt) || attempt < 1) {
        throw new RangeError('Restart attempt must be a positive integer.');
    }
    return Math.min(1000 * (2 ** (attempt - 1)), MAX_AGENT_RESTART_DELAY_MS);
}
// How long a process asked to stop has to exit before it is killed. A hung one may never handle the SIGINT.
const STOP_GRACE_MS = 5000;

/** The argv passed to init_agent.js. An empty/null first message adds no -m (no default wording). */
export function buildAgentArgs({ name, port, load_memory = false, init_message = null, count_id = 0, note = null }) {
    const args = [init_agent_path, name, '-n', name, '-c', count_id];
    if (load_memory) args.push('-l', String(load_memory));
    if (init_message) args.push('-m', init_message);
    if (note) args.push('-q', note);
    args.push('-p', port);
    return args;
}

export class AgentProcess {
    constructor(name, port, process_token) {
        this.name = name;
        this.port = port;
        this.process_token = process_token;
        this.stop_grace_ms = STOP_GRACE_MS;
        this.restartRequested = false;
        this.restartAttempts = 0;
        this.restartTimer = null;
        // undefined means no restart message was set: a restart uses the default wording. null/'' means an
        // intentional empty first message, which must start without -m instead of falling back to the default.
        this.restart_message = undefined;
        this.initial_options = null;
        this.has_started = false;
    }

    /** What a restart prompts the agent with: what was set for the next one (restart_message), once, or that it was restarted. */
    takeRestartMessage() {
        const message = this.restart_message === undefined ? 'Agent process restarted.' : this.restart_message;
        this.restart_message = undefined;
        return message;
    }

    /** Keeps the options a stopped agent was created with so its first start uses them, not restart wording. */
    setInitialOptions(options = {}) {
        this.initial_options = {
            load_memory: options.load_memory ?? false,
            init_message: options.init_message ?? null,
            note: options.note ?? null,
        };
    }

    start(load_memory=false, init_message=null, count_id=0, note=null) {
        this.has_started = true;
        this.count_id = count_id;
        this.running = true;
        this.stopping = false;
        this.restartRequested = false;

        const args = buildAgentArgs({
            name: this.name, port: this.port, load_memory, init_message, count_id, note,
        });

        const agentEnv = { ...process.env, MINDCRAFT_AGENT_TOKEN: this.process_token };
        delete agentEnv.MINDCRAFT_CONTROL_TOKEN;
        const agentProcess = spawn(process.execPath, args, {
            stdio: ['inherit', 'pipe', 'pipe'],
            env: agentEnv,
        });

        // what the agent prints goes to this console as before, and is added to bots/<name>/output.log, which is
        // never cut short or written over here: each start and each exit gets a line of its own in it
        let output = null;
        try {
            const dir = path.join(dirs.bots, this.name);
            mkdirSync(dir, { recursive: true });
            output = createWriteStream(path.join(dir, 'output.log'), { flags: 'a' });
            output.on('error', () => { output = null; });
            output.write(`\n---- ${new Date().toISOString()} started ----\n`);
        } catch { output = null; }
        agentProcess.stdout?.on('data', (data) => { process.stdout.write(data); output?.write(data); });
        agentProcess.stderr?.on('data', (data) => { process.stderr.write(data); output?.write(data); });

        const startedAt = Date.now();
        let last_restart = Date.now();
        agentProcess.on('exit', (code, signal) => {
            console.log(`Agent process exited with code ${code} and signal ${signal}`);
            output?.end(`---- ${new Date().toISOString()} exited with code ${code} and signal ${signal} ----\n`);
            this.running = false;
            logoutAgent(this.name);

            if (this.restartRequested) {
                this.restartRequested = false;
                console.log(`Stopped agent ${this.name}. Now restarting.`);
                this._restart();
                return;
            }

            if (this.restartsAfter(code, signal)) {
                // A process that was stable for a minute starts a fresh retry budget.
                if (Date.now() - startedAt >= STABLE_AGENT_RUNTIME_MS) {
                    this.restartAttempts = 0;
                }
                if (this.restartAttempts >= MAX_AGENT_RESTART_ATTEMPTS) {
                    console.error(`Agent process has failed to restart ${MAX_AGENT_RESTART_ATTEMPTS} times; giving up.`);
                    return;
                }
                // agent must run for at least 10 seconds before restarting, and longer
                // the more often it has failed (exponential backoff, capped).
                const wait = Math.max(10000, getAgentRestartDelay(this.restartAttempts + 1));
                if (Date.now() - last_restart < wait) {
                    console.error(`Agent process exited too quickly and will not be restarted.`);
                    return;
                }
                this.restartAttempts++;
                console.log(`Restarting agent (attempt ${this.restartAttempts} of ${MAX_AGENT_RESTART_ATTEMPTS})...`);
                this._restart();
                last_restart = Date.now();
            }
        });

        agentProcess.on('error', (err) => {
            console.error('Agent process error:', err);
        });

        this.process = agentProcess;
        // A process that hangs before it connects to the MindServer is killed like one that hangs later.
        startAgentWatchdog(this.name, { agentProcess: this });
    }

    _restart() {
        const message = this.takeRestartMessage();
        if (this.count_id === undefined) this.start(true, message);
        else this.start(true, message, this.count_id);
    }

    /** The first start of an agent that was created stopped (for example from a loaded session). */
    _startInitial() {
        const options = this.initial_options || {};
        let init_message = options.init_message ?? null;
        if (this.restart_message !== undefined) {
            init_message = this.restart_message;
            this.restart_message = undefined;
        }
        this.start(!!options.load_memory, init_message, this.count_id ?? 0, options.note ?? null);
    }

    // Whether an agent whose process exited is started again: after a crash or a kill, but not after a
    // clean exit, an interrupt, or a stop that was asked for, however the process ended.
    restartsAfter(code, signal) {
        return code !== 0 && signal !== 'SIGINT' && !this.stopping;
    }

    stop() {
        this.restartRequested = false;
        this._stopCurrent();
    }

    _stopCurrent() {
        if (!this.running || this.stopping) return;
        // A stop asked for is not undone: the process is neither restarted nor taken for hung (the
        // MindServer's watchdog) while it shuts down.
        this.stopping = true;
        const child = this.process;
        child.kill('SIGINT');
        const killTimer = setTimeout(() => {
            if (child.exitCode !== null || child.signalCode !== null) return;
            console.warn(`Agent ${this.name} did not stop in time. Killing its process.`);
            child.kill('SIGKILL');
        }, this.stop_grace_ms);
        killTimer.unref();
        child.once('exit', () => clearTimeout(killTimer));
    }

    /** Stops the process and waits until it is gone, for at most this long. Rejects if it is still alive. */
    async stopAndWait(ms = this.stop_grace_ms + 1000) {
        const child = this.process;
        if (!child || child.exitCode !== null || child.signalCode !== null) {
            this.running = false;
            return;
        }
        await new Promise((resolve, reject) => {
            const onExit = () => { clearTimeout(timer); resolve(); };
            const timer = setTimeout(() => {
                child.off?.('exit', onExit);
                reject(new Error(`Agent ${this.name} did not stop within ${ms} ms.`));
            }, ms);
            child.once('exit', onExit);
            this.stop();
        });
    }

    forceRestart() {
        // Not process.killed: it is set once a signal is sent, and a process asked to stop may still be running.
        if (this.running && this.process) {
            console.log(`Agent process for ${this.name} is still running. Attempting to force restart.`);

            this.restartRequested = true;
            this._stopCurrent();
        } else if (!this.has_started && this.initial_options) {
            this._startInitial();
        } else {
            this._restart();
        }
    }
}
