// SPDX-License-Identifier: CC0-1.0
// Clears away the worlds of earlier live runs.
//
// Every Java live script starts a throwaway server in a new folder under server_data, so no run sees what
// another left behind. The server fills that folder with its world, its logs and what its jar unpacks, tens of
// megabytes each run. A script may also write its own results there after the server is down (results.json,
// the replies it played, the agent's log), to be read later. So each new server clears the folders of earlier
// runs: what the server made goes, and what the script wrote stays.
import path from 'node:path';
import { readdirSync, rmSync, statSync } from 'node:fs';

// The folders a live script's Java server is made in, each named by its start time, and by its port when two
// servers may start in the same moment: vanilla_fixture.js makes `agent-verification-<time>-<port>`, and
// mining_scenarios.js `verification-<time>`.
const WORLD = /^(agent-)?verification-(\d+)(-\d+)?$/;
// What only a script writes there: such files are kept.
const RESULTS = /^(results|replies.*|agent-log\.txt)/;
const HOUR_MS = 60 * 60 * 1000;

/**
 * Clears the test worlds under `root` that started over an hour ago: a folder with nothing a script wrote is
 * removed, and one with a script's results keeps only those. The hour leaves alone a run that may still be
 * going, in a second checkout or a terminal of its own.
 * @param {object} [options]
 * @param {string} [options.root] - where the worlds are
 * @param {number} [options.now]
 * @param {object} [options.env] - MC_TEST_KEEP_WORLDS=1 keeps them all whole, to look into a world after a run
 * @returns {string[]} the folders removed or cleared
 */
export function pruneTestWorlds({ root = 'server_data', now = Date.now(), env = process.env } = {}) {
    if (env.MC_TEST_KEEP_WORLDS === '1') return [];
    let names;
    try { names = readdirSync(root); } catch { return []; }
    const cleared = [];
    for (const name of names) {
        const match = WORLD.exec(name);
        if (!match || now - Number(match[2]) < HOUR_MS) continue;
        const dir = path.join(root, name);
        try {
            if (!statSync(dir).isDirectory()) continue;
            const files = readdirSync(dir);
            const rest = files.filter(file => !RESULTS.test(file));
            if (rest.length === files.length) {
                rmSync(dir, { recursive: true, force: true });
            } else if (rest.length) {
                for (const file of rest) rmSync(path.join(dir, file), { recursive: true, force: true });
            } else {
                continue; // only results left: cleared already
            }
            cleared.push(dir);
        } catch { /* gone already, or not ours to remove: leave it */ }
    }
    return cleared;
}
