// A Java test server goes with the script that started it.
//
// The live scripts start a throwaway server as a child process and stop it when they are done. A server must not
// outlive its script: it holds its port and a gigabyte of memory, and the next script on that port can't start
// one of its own. So:
//
// - when the script's process exits, however it exits, its server is killed (the world is thrown away anyway);
// - Ctrl-C and kill end the script the ordinary way, so the above happens then too;
// - a server whose script was killed outright (kill -9) is found by the next start, from a note left in its
//   world folder, and killed;
// - a port still in use says so at once, before a server is started on it.
import { createServer } from 'node:net';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';

// The note each server leaves in its world folder: its pid and its script's.
const NOTE = 'test-server.json';

// Ctrl-C or a kill ends a script without its 'exit' event, so it would leave its server running. With these,
// it exits the ordinary way and its server goes with it. Added once, and only by a script that starts a server.
let signalsHooked = false;
export function exitOnSignals() {
    if (signalsHooked) return;
    signalsHooked = true;
    for (const [signal, number] of [['SIGINT', 2], ['SIGTERM', 15], ['SIGHUP', 1]]) process.once(signal, () => process.exit(128 + number));
}

/** Whether a process of this machine is still running. */
export function alive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error.code === 'EPERM';
    }
}

/** The command line of a running process, or '' if it can't be read. */
function commandOf(pid) {
    const ps = spawnSync('ps', ['-p', String(pid), '-ww', '-o', 'command='], { encoding: 'utf8' });
    return ps.status === 0 ? ps.stdout.trim() : '';
}

/** The jar path a spawned child was started with (`-jar <path>`), or null. */
function jarOf(child) {
    const args = child.spawnargs ?? [];
    const at = args.indexOf('-jar');
    return at >= 0 && typeof args[at + 1] === 'string' ? args[at + 1] : null;
}

/**
 * Ties a server, a child process of this script, to the script: it is killed when the script exits, and a note
 * in its folder lets a later start find it if the script is killed outright.
 * @param {import('node:child_process').ChildProcess} child - the server
 * @param {string} dir - its world folder
 */
export function releaseOnExit(child, dir) {
    const jar = jarOf(child);
    try {
        writeFileSync(path.join(dir, NOTE), JSON.stringify({ server: child.pid, owner: process.pid, host: hostname(), ...(jar ? { jar } : {}) }));
    } catch { /* a server without a note is still killed on exit */ }
    const kill = () => {
        if (child.exitCode === null && child.signalCode === null) {
            try { child.kill('SIGKILL'); } catch { /* gone already */ }
        }
    };
    process.on('exit', kill);
    child.once('exit', () => process.off('exit', kill));
    exitOnSignals();
}

/**
 * Kills the test servers this machine's earlier scripts left running when they were killed outright: those with
 * a note under `root` whose script is gone and whose server is still a running Java server. Settles once they
 * are gone, so their ports are free again.
 * @param {object} [options]
 * @param {string} [options.root] - where the world folders are
 * @returns {Promise<number[]>} the pids killed
 */
export async function pruneLeftoverServers({ root = 'server_data' } = {}) {
    let names;
    try { names = readdirSync(root); } catch { return []; }
    const killed = [];
    for (const name of names) {
        const note = path.join(root, name, NOTE);
        if (!existsSync(note)) continue;
        let held;
        try { held = JSON.parse(readFileSync(note, 'utf8')); } catch { continue; }
        if (held.host !== hostname() || alive(held.owner)) continue;
        // Only a process that is still the noted server jar: a pid can be reused once its process is gone.
        if (alive(held.server)) {
            const command = commandOf(held.server);
            const matchesJar = typeof held.jar !== 'string' || !held.jar || command.includes(held.jar);
            if (command.includes('-jar') && matchesJar) {
                try {
                    process.kill(held.server, 'SIGKILL');
                    killed.push(held.server);
                } catch { /* not ours to kill after all */ }
            }
        }
        rmSync(note, { force: true });
    }
    for (const until = Date.now() + 10000; killed.some(alive) && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 100));
    return killed;
}

/**
 * Throws at once, saying why, if something on this machine already listens on the port a server is about to use.
 * @param {number} port
 * @param {string} [host]
 */
export async function assertPortFree(port, host = '127.0.0.1') {
    const free = await new Promise(resolve => {
        const probe = createServer();
        probe.once('error', () => resolve(false));
        probe.listen(port, host, () => probe.close(() => resolve(true)));
    });
    if (!free) {
        throw new Error(`Port ${port} is already in use, so the test server can't start there: another live script ` +
            'on the same port, or something else. Wait for it, or give this script another port.');
    }
}
