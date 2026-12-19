// A Java test server goes with the script that started it (tests/helpers/test_servers.js), and one that doesn't
// start is stopped and its folder removed (tests/live/vanilla_fixture.js). Stand-in processes play the server
// and its script; no Minecraft server is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { alive, assertPortFree, pruneLeftoverServers, releaseOnExit } from './helpers/test_servers.js';

// Reading a process's command line takes `ps`, and the stand-in servers are shell scripts.
const posixOnly = process.platform === 'win32' && 'needs ps and a POSIX shell';

function tempDir(t, prefix) {
    const dir = mkdtempSync(path.join(tmpdir(), prefix));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

/** A process that looks like a server jar to `ps`: it runs until killed, with `-jar` on its command line. */
function standInServer(jar = 'server.jar') {
    return spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', '--', '-jar', jar], { stdio: 'ignore' });
}

/** The pid of a process that has come and gone. */
function deadPid() {
    return spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout.trim() * 1;
}

function worldWith(root, name, note) {
    const dir = path.join(root, name);
    mkdirSync(dir, { recursive: true });
    if (note) writeFileSync(path.join(dir, 'test-server.json'), JSON.stringify(note));
    return dir;
}

async function freePort() {
    const probe = createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    return port;
}

// ---- The helper ----------------------------------------------------------------------------------------

test('a server whose script is gone is killed, and its note cleared', { skip: posixOnly }, async t => {
    const root = tempDir(t, 'test-servers-');
    const server = standInServer();
    const dir = worldWith(root, 'agent-verification-1', { server: server.pid, owner: deadPid(), host: hostname(), jar: 'server.jar' });
    await new Promise(resolve => setTimeout(resolve, 200));
    const exited = once(server, 'exit'); // listened for first: the cleanup waits until the server is gone
    assert.deepEqual(await pruneLeftoverServers({ root }), [server.pid]);
    await exited;
    assert.equal(existsSync(path.join(dir, 'test-server.json')), false);
});

test("a server whose script still runs, or another machine's, is left alone", async t => {
    const root = tempDir(t, 'test-servers-');
    const server = standInServer();
    try {
        worldWith(root, 'mine', { server: server.pid, owner: process.pid, host: hostname() });
        worldWith(root, 'elsewhere', { server: server.pid, owner: deadPid(), host: `${hostname()}-not` });
        worldWith(root, 'no-note');
        assert.deepEqual(await pruneLeftoverServers({ root }), []);
        assert.ok(alive(server.pid));
    } finally {
        server.kill('SIGKILL');
    }
});

test('a pid that now belongs to something other than a server jar is not killed', async t => {
    const root = tempDir(t, 'test-servers-');
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    try {
        worldWith(root, 'reused', { server: other.pid, owner: deadPid(), host: hostname(), jar: 'server.jar' });
        assert.deepEqual(await pruneLeftoverServers({ root }), []);
        assert.ok(alive(other.pid));
    } finally {
        other.kill('SIGKILL');
    }
});

test('a pid reused by a server running another jar is not killed', async t => {
    const root = tempDir(t, 'test-servers-');
    const other = standInServer('other.jar');
    try {
        worldWith(root, 'reused-jar', { server: other.pid, owner: deadPid(), host: hostname(), jar: 'server.jar' });
        await new Promise(resolve => setTimeout(resolve, 200));
        assert.deepEqual(await pruneLeftoverServers({ root }), []);
        assert.ok(alive(other.pid));
    } finally {
        other.kill('SIGKILL');
    }
});

test('a server is noted in its folder, and killed when its script exits without stopping it', async t => {
    const root = tempDir(t, 'test-servers-');
    // A script that starts a stand-in server, ties it to itself and exits at once.
    const script = `
        import { spawn } from 'node:child_process';
        import { releaseOnExit } from ${JSON.stringify(pathToFileURL(path.resolve('tests/helpers/test_servers.js')).href)};
        const server = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', '--', '-jar', 'x'], { stdio: 'ignore' });
        releaseOnExit(server, ${JSON.stringify(root)});
        console.log(server.pid);
        process.exit(0);`;
    const ran = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    const pid = Number(ran.stdout.trim());
    assert.ok(pid > 0, ran.stderr);
    const note = JSON.parse(readFileSync(path.join(root, 'test-server.json'), 'utf8'));
    assert.equal(note.server, pid);
    assert.equal(note.jar, 'x');
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(alive(pid), false);
});

test('a port in use says so at once', async () => {
    const holder = createServer();
    await new Promise(resolve => holder.listen(0, '127.0.0.1', resolve));
    const { port } = holder.address();
    try {
        await assert.rejects(assertPortFree(port), new RegExp(`Port ${port} is already in use`));
    } finally {
        holder.close();
    }
    await assertPortFree(port);
});

// ---- The fixture -----------------------------------------------------------------------------------------

/**
 * Runs vanillaFixture in a script of its own, in a scratch folder, with `java` standing in for Java. The script
 * prints `RESULT <json>`: the fixture's error, or the started server's pid and folder, and then exits without
 * stopping the server.
 */
function runFixture(cwd, { java, port }) {
    const fixture = pathToFileURL(path.resolve('tests/live/vanilla_fixture.js')).href;
    const script = `
        import { vanillaFixture } from ${JSON.stringify(fixture)};
        try {
            const server = await vanillaFixture(${port});
            const note = JSON.parse((await import('node:fs')).readFileSync(server.dir + '/test-server.json', 'utf8'));
            console.log('RESULT ' + JSON.stringify({ pid: note.server, dir: server.dir }));
        } catch (error) {
            console.log('RESULT ' + JSON.stringify({ error: error.message }));
        }
        process.exit(0);`;
    const jar = path.join(cwd, 'server.jar');
    writeFileSync(jar, '');
    return new Promise((resolve, reject) => {
        execFile(process.execPath, ['--input-type=module', '-e', script],
            { cwd, timeout: 60000, env: { ...process.env, MC_TEST_JAVA: java, MC_TEST_SERVER_JAR: jar } },
            (error, stdout, stderr) => {
                const line = stdout.split('\n').find(each => each.startsWith('RESULT '));
                if (!line) return reject(new Error(`no result\n${error?.message ?? ''}\n${stdout}\n${stderr}`));
                resolve(JSON.parse(line.slice('RESULT '.length)));
            });
    });
}

/** A shell script that stands in for `java`: it runs `body`, with the arguments the fixture gives Java. */
function standInJava(dir, body) {
    const file = path.join(dir, 'java');
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
}

const worldsIn = cwd => existsSync(path.join(cwd, 'server_data')) ? readdirSync(path.join(cwd, 'server_data')) : [];

test('a server that ends before it starts is reported, with its log, and its folder removed', { skip: posixOnly }, async t => {
    const cwd = tempDir(t, 'test-fixture-');
    const java = standInJava(cwd, 'echo "Error: Unable to access jarfile" >&2\nexit 1');
    const result = await runFixture(cwd, { java, port: await freePort() });
    assert.match(result.error ?? '', /ended before it started \(exit code 1\).*Unable to access jarfile/s);
    assert.deepEqual(worldsIn(cwd), []);
});

test('a Java that cannot be run is reported, and the folder removed', async t => {
    const cwd = tempDir(t, 'test-fixture-');
    const result = await runFixture(cwd, { java: path.join(cwd, 'no-such-java'), port: await freePort() });
    assert.match(result.error ?? '', /ended before it started \(spawn .*ENOENT\)/);
    assert.deepEqual(worldsIn(cwd), []);
});

test('a port in use stops the fixture before it makes a folder or starts a server', async t => {
    const cwd = tempDir(t, 'test-fixture-');
    const holder = createServer();
    await new Promise(resolve => holder.listen(0, '127.0.0.1', resolve));
    try {
        const { port } = holder.address();
        const result = await runFixture(cwd, { java: path.join(cwd, 'no-such-java'), port });
        assert.match(result.error ?? '', new RegExp(`Port ${port} is already in use`));
        assert.deepEqual(worldsIn(cwd), []);
    } finally {
        holder.close();
    }
});

test('a started server goes when its script exits without stopping it, and a later start finds one left behind', { skip: posixOnly }, async t => {
    const cwd = tempDir(t, 'test-fixture-');
    // Says it is done, as the server does once it is up, and runs until killed, with `-jar` on its command line.
    const java = standInJava(cwd, `exec "${process.execPath}" -e "console.log('Done (0.1s)!'); setInterval(() => {}, 1000)" -- "$@"`);
    const started = await runFixture(cwd, { java, port: await freePort() });
    assert.ok(started.pid > 0, started.error);
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(alive(started.pid), false, 'killed when its script exited');

    // A server whose script was killed outright is still running: the next start kills it.
    const left = standInServer();
    writeFileSync(path.join(started.dir, 'test-server.json'), JSON.stringify({ server: left.pid, owner: deadPid(), host: hostname() }));
    const exited = once(left, 'exit');
    const next = await runFixture(cwd, { java, port: await freePort() });
    assert.ok(next.pid > 0, next.error);
    await exited;
    assert.equal(alive(left.pid), false, 'the server left behind is gone');
});
