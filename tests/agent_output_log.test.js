// An agent's output.log keeps everything its process printed, up to the very end: what is still in the pipes
// when the process exits, often a crash's stack trace, is written before the line that says it exited.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeOutput } from '../src/process/agent_process.js';

const root = mkdtempSync(path.join(tmpdir(), 'ce-output-log-'));
after(() => rmSync(root, { recursive: true, force: true }));

// A child process as pipeOutput sees it. Node fires 'exit' when the process ends, and 'close' once its
// output streams have ended, which can be later.
function fakeChild() {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    return child;
}

test('lines read after the process exited are kept, and the exit line comes last', async t => {
    t.mock.method(process.stdout, 'write', () => true);
    t.mock.method(process.stderr, 'write', () => true);
    const file = path.join(root, 'crashed', 'output.log');
    const child = fakeChild();
    pipeOutput(child, file);
    child.stdout.write('working\n');
    await new Promise(resolve => setImmediate(resolve));
    child.emit('exit', 1, null);
    child.stderr.write('Error: boom\n    at the stack trace\n');
    child.stdout.end();
    child.stderr.end();
    await Promise.all([once(child.stdout, 'end'), once(child.stderr, 'end')]);
    child.emit('close', 1, null);
    await new Promise(resolve => setTimeout(resolve, 50));
    const text = readFileSync(file, 'utf8');
    assert.match(text, /started ----\nworking\nError: boom\n {4}at the stack trace\n---- .* exited with code 1 and signal null ----\n$/);
});
