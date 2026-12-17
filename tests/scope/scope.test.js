// Which world the bot is in decides which memory it opens. A world opened to LAN gets a new port every session,
// so a key that includes the address would lose everything each time. The key is the world itself (its seed, as
// the server shares it, or the world_id setting) and the dimension. Each world's files are written so that a
// crash or a damaged file costs that one file and nothing more.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { scopeOf } from '../../src/agent/scope/scope.js';
import { readJsonFile, scopeDir, writeJsonFile } from '../../src/agent/scope/files.js';

const lan = port => ({ host: 'lan-host', port });
const botIn = (worldIdentity, dimension = 'overworld') => ({ worldIdentity, game: { dimension } });

function tempDir(t) {
    const dir = mkdtempSync(path.join(tmpdir(), 'scope-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

test('a world with a known seed is the same scope whatever address it is reached at', () => {
    const bot = botIn('2216047223550517800');
    assert.equal(scopeOf(bot, lan(51234)), 'world:2216047223550517800/overworld');
    assert.equal(scopeOf(bot, lan(60111)), scopeOf(bot, lan(51234)), 'a new LAN port is the same world');
    assert.notEqual(scopeOf(botIn('2216047223550517800', 'the_nether'), lan(51234)), scopeOf(bot, lan(51234)),
        'each dimension still has its own memory');
});

test('the world_id setting names the world instead of the seed', () => {
    assert.equal(scopeOf(botIn('2216047223550517800'), { ...lan(51234), world_id: 'home' }), 'world:home/overworld');
});

test('with no seed to go by, the address is all that tells worlds apart', () => {
    assert.equal(scopeOf(botIn(undefined), lan(51234)), 'lan-host:51234/unknown/overworld');
    // Some servers hide the seed by sending zero. Every such server would otherwise share one memory.
    assert.equal(scopeOf(botIn('0'), lan(51234)), 'lan-host:51234/unknown/overworld');
});

test('each scope gets a folder of its own, safe to name whatever the scope says', t => {
    const base = tempDir(t);
    const overworld = scopeDir(base, 'world:2216047223550517800/overworld');
    assert.equal(path.dirname(overworld), base);
    assert.match(path.basename(overworld), /^[A-Za-z0-9._-]+$/);
    assert.notEqual(scopeDir(base, 'world:2216047223550517800/the_nether'), overworld);
    assert.equal(scopeDir(base, 'world:2216047223550517800/overworld'), overworld, 'the same scope, the same folder');
});

test('a file is written whole or not at all, and one that cannot be read is set aside, not lost', t => {
    const dir = tempDir(t);
    const file = path.join(dir, 'deep', 'things.json');
    const timing = {};
    writeJsonFile(file, () => ({ scope: 'world:1/overworld', things: [1, 2] }), { timing });
    assert.deepEqual(readJsonFile(file), { scope: 'world:1/overworld', things: [1, 2] });
    assert.ok(timing.bytes > 0 && timing.buildMs >= 0 && timing.writeMs >= 0, 'the write is timed when asked');
    assert.deepEqual(readdirSync(path.dirname(file)), ['things.json'], 'no temporary file left behind');

    assert.equal(readJsonFile(path.join(dir, 'missing.json')), null);
    writeFileSync(file, '{"scope": "world:1/overw');
    const warnings = [];
    assert.equal(readJsonFile(file, { warn: w => warnings.push(w) }), null, 'a damaged file reads as nothing');
    assert.equal(existsSync(file), false);
    assert.match(readdirSync(path.dirname(file))[0], /^things\.json\.damaged-\d+$/, 'kept beside it for a look');
    assert.equal(warnings.length, 1);

    writeJsonFile(file, () => ({ scope: 'world:2/overworld' }));
    assert.equal(readJsonFile(file, { check: data => (data.scope === 'world:1/overworld' ? null : 'another world'), warn: () => {} }), null,
        'a file its reader turns down is set aside too');
});
