// A save copies the bot folders while their agents are still writing: a file that disappears between being listed
// and being copied, like the temporary file an agent writes its memory through and renames, is no reason to fail.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { syncDir } from '../src/mindcraft/sessions.js';

const root = mkdtempSync(path.join(tmpdir(), 'ce-session-sync-'));
after(() => rmSync(root, { recursive: true, force: true }));

test('a save of a folder whose temporary files come and go does not throw, and does not keep them', async () => {
    const working = path.join(root, 'bots', 'busy'), saved = path.join(root, 'saved', 'busy');
    mkdirSync(working, { recursive: true });
    writeFileSync(path.join(working, 'output.log'), 'started\n');
    // an agent saving its memory as history.js does: through a temporary file it then renames
    const writer = new Worker(`
        const { writeFileSync, renameSync } = require('node:fs');
        const { workerData, parentPort } = require('node:worker_threads');
        const file = workerData + '/memory.json', temporary = file + '.' + process.pid + '.tmp';
        let stop = false;
        parentPort.on('message', () => { stop = true; });
        (function loop() {
            for (let i = 0; i < 50; i++) { writeFileSync(temporary, '{"memory":' + i + '}'); renameSync(temporary, file); }
            if (!stop) setImmediate(loop); else parentPort.close();
        })();
    `, { eval: true, workerData: working });
    try {
        for (let i = 0; i < 3000; i++) syncDir(working, saved);
    } finally {
        writer.postMessage('stop');
        await new Promise(resolve => writer.once('exit', resolve));
    }
    syncDir(working, saved);
    assert.deepEqual(readdirSync(saved).sort(), ['memory.json', 'output.log']);
});
