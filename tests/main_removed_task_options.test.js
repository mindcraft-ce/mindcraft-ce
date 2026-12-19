// MineCollab task runs were removed. main.js refuses their options with a clear error instead of starting the
// normal profiles and never exiting, which would hang a script waiting for the run to end.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const main = fileURLToPath(new URL('../main.js', import.meta.url));

function runMain(args) {
    return new Promise(resolve => {
        // No profiles and a port nothing uses: if main.js does start, it does nothing that lasts past the kill.
        const child = spawn(process.execPath, [main, ...args], {
            env: { ...process.env, PROFILES: '[]', SETTINGS_JSON: JSON.stringify({ profiles: [], auto_open_ui: false }),
                MINDSERVER_PORT: '1' },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let output = '';
        child.stdout.on('data', data => { output += data; });
        child.stderr.on('data', data => { output += data; });
        const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
        child.on('exit', code => { clearTimeout(timer); resolve({ code, output }); });
    });
}

for (const args of [['--task_path', 'tasks.json'], ['--task_id', 'craft_1'], ['--task_path=tasks.json', '--task_id=craft_1']]) {
    test(`main.js exits with an error for ${args.join(' ')}`, { timeout: 30000 }, async () => {
        const { code, output } = await runMain(args);
        assert.equal(code, 1);
        assert.match(output, /--task_path and --task_id are no longer supported/);
    });
}
