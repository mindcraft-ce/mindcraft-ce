import { spawn } from 'child_process';
import { createWriteStream, mkdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getBindHost, logoutAgent, startAgentWatchdog } from '../mindcraft/mindserver.js';
import { dirs } from '../mindcraft/sessions.js';
import { SERVER_AWAY } from './exit_codes.js';

const init_agent_path = fileURLToPath(new URL('./init_agent.js', import.meta.url));
// Automatic process restarts are bounded and delayed so a broken agent cannot spin in a tight crash loop.
export const MAX_AGENT_RESTART_ATTEMPTS = 5;
const STABLE_AGENT_RUNTIME_MS = 60_000;
const MAX_AGENT_RESTART_DELAY_MS = 10_000;
// A server that is away is tried for an hour: first as quickly as after a crash, then less and less often.
const SERVER_WAIT_MS = 30_000;
const MAX_SERVER_WAIT_MS = 5 * 60_000;
const SERVER_WAIT_LIMIT_MS = 60 * 60_000;

export function getAgentRestartDelay(attempt) {
    if (!Number.isInteger(attempt) || attempt < 1) {
        throw new RangeError('Restart attempt must be a positive integer.');
    }
    return Math.min(1000 * (2 ** (attempt - 1)), MAX_AGENT_RESTART_DELAY_MS);
}

/** How long to wait before this try to join a server that is away. */
function getServerWaitDelay(attempt) {
    if (attempt <= MAX_AGENT_RESTART_ATTEMPTS) return getAgentRestartDelay(attempt);
    return Math.min(SERVER_WAIT_MS * (2 ** (attempt - MAX_AGENT_RESTART_ATTEMPTS - 1)), MAX_SERVER_WAIT_MS);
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

/**
 * What an agent prints goes to this console, and is added to its output.log, which is never cut short or written
 * over here: each start and each end gets a line of its own in it. The closing line is written once the child has
 * 'close'd, when its output has been read to the end. On 'exit' its pipes can still hold the last lines, which
 * after a crash are often the stack trace.
 */
export function pipeOutput(child, file) {
    let output = null;
    try {
        mkdirSync(path.dirname(file), { recursive: true });
        output = createWriteStream(file, { flags: 'a' });
        output.on('error', () => { output = null; });
        output.write(`\n---- ${new Date().toISOString()} started ----\n`);
    } catch { output = null; }
    child.stdout?.on('data', (data) => { process.stdout.write(data); output?.write(data); });
    child.stderr?.on('data', (data) => { process.stderr.write(data); output?.write(data); });
    child.once('close', (code, signal) => {
        output?.end(`---- ${new Date().toISOString()} exited with code ${code} and signal ${signal} ----\n`);
        output = null;
    });
}

export class AgentProcess {
    constructor(name, port, process_token) {
        this.name = name;
        this.port = port;
        this.process_token = process_token;
        this.stop_grace_ms = STOP_GRACE_MS;
        this.restartAttempts = 0;
        // Tries in a row that found the server away, and when the first of them ended (null when the last one didn't).
        this.serverAttempts = 0;
        this.awaySince = null;
        this.restartTimer = null;
        // Keep process I/O and lifecycle dependencies replaceable for deterministic process-level tests.
        this.spawnProcess = spawn;
        this.pipeOutput = pipeOutput;
        this.startWatchdog = startAgentWatchdog;
        this.logoutAgent = logoutAgent;
        // Asked before an automatic restart: a promise to wait for, or null when there is nothing to.
        this.beforeRestart = null;
        this.restartRequested = false;
        // undefined means no restart message was set: a restart uses the default wording. null/'' means an
        // intentional empty first message, which must start without -m instead of falling back to the default.
        this.restart_message = undefined;
        this.initial_options = null;
        this.has_started = false;
        this.pending_start = null;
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

    start(load_memory=false, init_message=null, count_id=0, note=null, automatic_restart=false) {
        this.has_started = true;
        this.count_id = count_id;
        this.running = true;
        this.stopping = false;
        this.restartRequested = false;
        // Only an automatic retry carries the previous crash count forward. A user start starts a new budget.
        if (!automatic_restart) {
            this.restartAttempts = 0;
            this.serverAttempts = 0;
            this.awaySince = null;
        }
        this.started_with = [load_memory, init_message, count_id, note];
        this.clearRestartTimer();

        const args = buildAgentArgs({
            name: this.name, port: this.port, load_memory, init_message, count_id, note,
        });

        const agentEnv = { ...process.env, MINDCRAFT_AGENT_TOKEN: this.process_token };
        delete agentEnv.MINDCRAFT_CONTROL_TOKEN;
        // What the agent serves itself, its browser view, is to be reached from where the MindServer is and no further.
        const host = getBindHost();
        if (host) agentEnv.MINDCRAFT_BIND_HOST = host;
        const agentProcess = this.spawnProcess(process.execPath, args, {
            stdio: ['inherit', 'pipe', 'pipe'],
            env: agentEnv,
        });

        this.pipeOutput(agentProcess, path.join(dirs.bots, this.name, 'output.log'));

        const startedAt = Date.now();
        let handledExit = false;
        const handleExit = (code, signal) => {
            // Some failed spawns emit both 'error' and 'close'. Do not account for the same failure twice.
            if (handledExit) return;
            handledExit = true;
            console.log(`Agent process exited with code ${code} and signal ${signal}`);
            this.running = false;
            // The token is essential: a late exit from an old process must not log out a replacement agent.
            this.logoutAgent(this.name, this.process_token);

            if (this.restartRequested) {
                this.restartRequested = false;
                this.restartAttempts = 0;
                console.log(`Stopped agent ${this.name}. Now restarting.`);
                this._restart(false);
                return;
            }

            if (!this.restartsAfter(code, signal)) return;

            const delay = code === SERVER_AWAY ? this._serverWait() : this._crashDelay(Date.now() - startedAt);
            if (delay === null) return;
            this.restartTimer = setTimeout(() => {
                this.restartTimer = null;
                // A manual stop/restart may have superseded this timer while the agent was down.
                const superseded = () => this.stopping || this.restartRequested || this.running;
                if (superseded()) return;
                // what must be found first is waited for. Not found, it is tried all the same
                const finding = this.beforeRestart?.();
                if (!finding) return this._restart(true);
                finding.catch(error => console.warn(`Before restarting ${this.name}: ${error.message}`))
                    .then(() => { if (!superseded()) this._restart(true); });
            }, delay);
            this.restartTimer.unref?.();
        };

        agentProcess.on('exit', handleExit);

        agentProcess.on('error', (err) => {
            console.error('Agent process error:', err);
            // A failed spawn has no PID and does not emit 'exit' on every supported Node version.
            // Feed it through the same bounded restart path; an error from a running process is just logged.
            if (agentProcess.pid === undefined) handleExit(null, null);
        });

        this.process = agentProcess;
        // A process that hangs before it connects to the MindServer is killed like one that hangs later.
        this.startWatchdog(this.name, { agentProcess: this });
    }

    /** How long to wait before the next try after a crash, or null to give up. */
    _crashDelay(ran_ms) {
        this.serverAttempts = 0;
        this.awaySince = null;
        // A process that ran steadily for a minute starts a fresh retry budget.
        if (ran_ms >= STABLE_AGENT_RUNTIME_MS) {
            this.restartAttempts = 0;
        }
        if (this.restartAttempts >= MAX_AGENT_RESTART_ATTEMPTS) {
            console.error(`Agent process has failed ${MAX_AGENT_RESTART_ATTEMPTS} automatic restarts; giving up.`);
            return null;
        }

        const attempt = this.restartAttempts + 1;
        const delay = getAgentRestartDelay(attempt);
        this.restartAttempts = attempt;
        console.log(`Restarting agent (attempt ${attempt} of ${MAX_AGENT_RESTART_ATTEMPTS}) in ${delay} ms...`);
        return delay;
    }

    /**
     * How long to wait before the next try to join a server that is away, or null to give up. It is no fault of the
     * agent's, so the crashes counted before it stay as they are.
     */
    _serverWait() {
        this.awaySince ??= Date.now();
        const left = this.awaySince + SERVER_WAIT_LIMIT_MS - Date.now();
        if (left <= 0) {
            console.error(`${this.name} could not join its Minecraft server for ${SERVER_WAIT_LIMIT_MS / 60_000} minutes; giving up. Start it again once the server is back.`);
            return null;
        }
        const delay = Math.min(getServerWaitDelay(++this.serverAttempts), left); // the last try is made as the time is up
        console.log(`${this.name} could not join its Minecraft server. Trying again in ${Math.ceil(delay / 1000)} s...`);
        return delay;
    }

    _restart(automatic = false) {
        // A start that never reached the server is made again as it was asked for, its first message included.
        if (automatic && this.awaySince !== null && this.restart_message === undefined) {
            this.start(...this.started_with, true);
            return;
        }
        const message = this.takeRestartMessage();
        // Preserve the original public start() argument shape for explicit restarts. Only the internal
        // automatic-retry path needs to carry the retry-budget flag through to start().
        if (automatic) this.start(true, message, this.count_id ?? 0, null, true);
        else if (this.count_id === undefined) this.start(true, message);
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

    clearRestartTimer() {
        if (this.restartTimer !== null) {
            clearTimeout(this.restartTimer);
            this.restartTimer = null;
        }
    }

    stop() {
        this.restartRequested = false;
        this.pending_start = null; // a start still waiting on its server is called off (see mindcraft.startAgent)
        this.clearRestartTimer();
        if (!this.running) {
            this.stopping = true;
            return;
        }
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
        if (!child || !this.running || child.exitCode !== null || child.signalCode !== null) {
            this.clearRestartTimer();
            this.stopping = true;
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
        // A user-requested restart starts a fresh retry budget and cancels any pending automatic retry.
        this.clearRestartTimer();
        this.restartAttempts = 0;
        this.stopping = false;
        // Not process.killed: it is set once a signal is sent, and a process asked to stop may still be running.
        if (this.running && this.process) {
            console.log(`Agent process for ${this.name} is still running. Attempting to force restart.`);

            this.restartRequested = true;
            this._stopCurrent();
        } else if (!this.has_started && this.initial_options) {
            this._startInitial();
        } else {
            this._restart(false);
        }
    }
}
