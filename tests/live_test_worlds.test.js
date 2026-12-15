// SPDX-License-Identifier: CC0-1.0
// Each Java live run makes a throwaway world folder; pruneTestWorlds clears away those of earlier runs, leaving
// alone the ones still young and keeping what a script wrote into the others.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:net';
import { pruneTestWorlds } from './helpers/test_worlds.js';

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;

// Server files every world folder has, besides what a script wrote there.
const SERVER_FILES = ['eula.txt', 'server.properties', 'usercache.json'];

function worlds(t, names) {
    const root = mkdtempSync(path.join(tmpdir(), 'test-worlds-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const [name, files = []] of names) {
        mkdirSync(path.join(root, name, 'world', 'region'), { recursive: true });
        mkdirSync(path.join(root, name, 'libraries'), { recursive: true });
        for (const file of [...SERVER_FILES, ...files]) writeFileSync(path.join(root, name, file), '{}');
    }
    return root;
}

const contents = (root, name) => readdirSync(path.join(root, name)).sort();

async function freePort() {
    const probe = createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    return port;
}

test('old test worlds go; a young one and other folders stay', t => {
    const root = worlds(t, [
        [`agent-verification-${NOW - 2 * HOUR}`],
        [`verification-${NOW - 3 * HOUR}`],
        [`agent-verification-${NOW - 4 * HOUR}-30010`],
        [`agent-verification-${NOW - 20 * 60 * 1000}-30020`],
        [`agent-verification-${NOW - 10 * 60 * 1000}`],
        ['local-test'],
    ]);
    const cleared = pruneTestWorlds({ root, now: NOW, env: {} }).map(dir => path.basename(dir)).sort();
    assert.deepEqual(cleared, [`agent-verification-${NOW - 2 * HOUR}`, `agent-verification-${NOW - 4 * HOUR}-30010`, `verification-${NOW - 3 * HOUR}`].sort());
    for (const name of cleared) assert.equal(existsSync(path.join(root, name)), false, name);
    assert.ok(existsSync(path.join(root, `agent-verification-${NOW - 20 * 60 * 1000}-30020`, 'world')), 'a young one named with its port');
    assert.ok(existsSync(path.join(root, `agent-verification-${NOW - 10 * 60 * 1000}`, 'world')), 'a run that may still be going');
    assert.ok(existsSync(path.join(root, 'local-test', 'world')), 'a folder that is not a test world');
});

test('an old world loses what the server made and keeps what its script wrote', t => {
    const agentRun = `agent-verification-${NOW - 5 * HOUR}-55918`;
    const miningRun = `verification-${NOW - 6 * HOUR}`;
    const root = worlds(t, [
        [agentRun, ['replies.json', 'profile.json', 'agent-log.txt', 'results.json']],
        [miningRun, ['results.json']],
    ]);
    const cleared = pruneTestWorlds({ root, now: NOW, env: {} }).map(dir => path.basename(dir)).sort();
    assert.deepEqual(cleared, [agentRun, miningRun].sort());
    assert.deepEqual(contents(root, agentRun), ['agent-log.txt', 'replies.json', 'results.json']);
    assert.deepEqual(contents(root, miningRun), ['results.json']);
    // Once cleared, there is nothing more to clear.
    assert.deepEqual(pruneTestWorlds({ root, now: NOW, env: {} }), []);
    assert.deepEqual(contents(root, agentRun), ['agent-log.txt', 'replies.json', 'results.json']);
});

test('MC_TEST_KEEP_WORLDS=1 keeps every world whole, and a missing folder is no error', t => {
    const name = `agent-verification-${NOW - 2 * HOUR}`;
    const root = worlds(t, [[name, ['results.json']]]);
    assert.deepEqual(pruneTestWorlds({ root, now: NOW, env: { MC_TEST_KEEP_WORLDS: '1' } }), []);
    assert.ok(existsSync(path.join(root, name, 'world')));
    assert.deepEqual(pruneTestWorlds({ root: path.join(root, 'nowhere'), now: NOW, env: {} }), []);
});

test('the fixture and the mining script clear old worlds before they make their own', async t => {
    const fixture = pathToFileURL(path.resolve('tests/live/vanilla_fixture.js')).href;
    const port = await freePort();
    const scripts = {
        fixture: ['--input-type=module', '-e', `await (await import(${JSON.stringify(fixture)})).vanillaFixture(${port});`],
        mining: [path.resolve('tests/live/mining_scenarios.js'), `--port=${port}`],
    };
    for (const [label, args] of Object.entries(scripts)) {
        // A world two days old, and no server jar: the script clears the world, then stops before it starts a server.
        const old = `agent-verification-${Date.now() - 48 * HOUR}-${port}`;
        const cwd = mkdtempSync(path.join(tmpdir(), 'test-worlds-run-'));
        t.after(() => rmSync(cwd, { recursive: true, force: true }));
        mkdirSync(path.join(cwd, 'server_data', old, 'world'), { recursive: true });
        const env = { ...process.env, MC_TEST_SERVER_JAR: path.join(cwd, 'no-such.jar') };
        delete env.MC_TEST_KEEP_WORLDS;
        const ran = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 60000 });
        assert.match(ran.stderr, /Set MC_TEST_SERVER_JAR/, `${label}: stopped for want of a jar\n${ran.stderr}`);
        assert.equal(existsSync(path.join(cwd, 'server_data', old)), false, label);
    }
});
