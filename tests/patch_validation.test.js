// Patch files stay applicable: hunk counts match, the new patches land on the right packages, and every patch
// applies cleanly to the published release of the package it names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { choosePatches, patchedPackage } from '../patches/apply.js';

const patchDir = path.resolve('patches');
const patchFiles = readdirSync(patchDir).filter(file => file.endsWith('.patch'));

function patchText(name) {
    return readFileSync(path.join(patchDir, name), 'utf8');
}

test('prismarine-physics 1.11.1 patch exists, matches the installed version, and is applied by apply.js', () => {
    const version = JSON.parse(readFileSync('node_modules/prismarine-physics/package.json', 'utf8')).version;
    assert.equal(version, '1.11.1');
    assert.equal(patchedPackage('prismarine-physics+1.11.1.patch'), 'prismarine-physics');
    assert.equal(patchedPackage(`prismarine-physics+${version}.patch`), 'prismarine-physics');
    assert.ok(patchFiles.includes('prismarine-physics+1.11.1.patch'));
    const { apply, skip } = choosePatches(patchFiles, ['prismarine-viewer', 'canvas'], () => true);
    assert.ok(apply.includes('prismarine-physics+1.11.1.patch'));
    assert.ok(!skip.includes('prismarine-physics+1.11.1.patch'));
    const patch = patchText('prismarine-physics+1.11.1.patch');
    assert.match(patch, /cave_vines_plant/);
    assert.match(patch, /otherVineIds\.has\(block\.type\)/);
});

test('viewer patch restores the numWorkers hunk and camera uses one worker', () => {
    const patch = patchText('prismarine-viewer+1.33.0.patch');
    assert.match(patch, /constructor \(renderer, numWorkers = 4\)/);
    assert.match(patch, /new WorldRenderer\(this\.scene, numWorkers\)/);
    const camera = readFileSync('src/agent/vision/camera.js', 'utf8');
    assert.match(camera, /new Viewer\(this\.renderer, 1\)/);
});

test('viewer patch keeps unknown entities on the fallback path instead of returning an unset mesh', () => {
    const patch = patchText('prismarine-viewer+1.33.0.patch');
    assert.doesNotMatch(patch, /if \(!e\) return/);
    assert.match(patch, /typeof entity\.width !== 'number'/);
    assert.match(patch, /if \(typeof entity\.width !== 'number' \|\| typeof entity\.height !== 'number'\) return null/);
});

test('pathfinder patch has one lava branch, not a duplicated unreachable one', () => {
    const patch = patchText('mineflayer-pathfinder+2.4.5.patch');
    const added = patch.split('\n').filter(line => line.includes('+') && line.includes('} else if (bot.entity.isInLava) {'));
    assert.equal(added.length, 1);
});

test('every patch file has internally consistent unified-diff hunk counts', () => {
    for (const file of patchFiles) {
        const lines = patchText(file).replace(/\n$/, '').split('\n');
        for (let i = 0; i < lines.length; i++) {
            const match = lines[i].match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
            if (!match) continue;
            const oldExpected = Number(match[2] ?? 1), newExpected = Number(match[4] ?? 1);
            let oldCount = 0, newCount = 0, j = i + 1;
            while (j < lines.length && !lines[j].startsWith('@@') && !lines[j].startsWith('diff --git')) {
                const line = lines[j];
                if (line.startsWith('+')) newCount++;
                else if (line.startsWith('-')) oldCount++;
                else if (!line.startsWith('\\')) { oldCount++; newCount++; }
                j++;
            }
            assert.equal(oldCount, oldExpected, `${file}:${i + 1} old-side count`);
            assert.equal(newCount, newExpected, `${file}:${i + 1} new-side count`);
            i = j - 1;
        }
    }
});

// The package as its release was published, from the tarball the lockfile names, found in npm's cache by its
// integrity hash and checked against it. Patches are written against that release, so that is what they are tried
// on: reversing an older patch on the installed (already patched) files can't rebuild it once the patch changes.
// Returns the folder the package was unpacked into, or a reason the release can't be had without the network.
function pristineRelease(name, version, dir) {
    const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages?.[`node_modules/${name}`];
    if (!lock) return { skip: `${name} is not in package-lock.json` };
    if (lock.version !== version || !lock.integrity || !lock.resolved?.endsWith(`/-/${name.split('/').pop()}-${version}.tgz`)) {
        return { skip: `the lockfile has ${name} from ${lock.resolved ?? lock.version}, not the ${version} release the patch is for` };
    }
    const installed = path.join('node_modules', name, 'package.json');
    if (existsSync(installed) && JSON.parse(readFileSync(installed, 'utf8')).version !== version) {
        return { skip: `the installed ${name} is not the ${version} release the patch is for` };
    }
    const [algorithm, digest] = lock.integrity.split(' ')[0].split('-');
    const hex = Buffer.from(digest, 'base64').toString('hex');
    const cache = process.env.npm_config_cache ??
        (process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA ?? homedir(), 'npm-cache') : path.join(homedir(), '.npm'));
    const tarball = path.join(cache, '_cacache', 'content-v2', algorithm, hex.slice(0, 2), hex.slice(2, 4), hex.slice(4));
    if (!existsSync(tarball)) return { skip: `${name}@${version} is not in the npm cache (${cache}); npm ci puts it there` };
    if (createHash(algorithm).update(readFileSync(tarball)).digest('hex') !== hex) {
        return { skip: `the npm cache's copy of ${name}@${version} does not match its integrity hash` };
    }
    const into = path.join(dir, name);
    mkdirSync(into, { recursive: true });
    const unpacked = spawnSync('tar', ['-xzf', tarball, '-C', into, '--strip-components=1'], { encoding: 'utf8' });
    if (unpacked.error?.code === 'ENOENT') return { skip: 'tar is not available' };
    assert.equal(unpacked.status, 0, `could not unpack ${name}@${version}:\n${unpacked.stderr}`);
    return { dir: into };
}

// Each patch applies to the release it names exactly: every hunk where its context says, with no fuzz.
for (const file of patchFiles) {
    test(`${file} applies cleanly to the published release`, t => {
        const name = patchedPackage(file);
        const version = path.basename(file, '.patch').split('+').pop();
        const dir = mkdtempSync(path.join(tmpdir(), 'ce-patch-dry-'));
        t.after(() => rmSync(dir, { recursive: true, force: true }));
        const release = pristineRelease(name, version, dir);
        if (release.skip) {
            t.skip(release.skip);
            return;
        }
        // patch-package writes paths as a/node_modules/<name>/...; -p2 leaves <name>/... under dir
        const result = spawnSync('patch', ['-p2', '--dry-run', '--fuzz=0', '-i', path.join(patchDir, file)], { cwd: dir, encoding: 'utf8' });
        if (result.error?.code === 'ENOENT') {
            t.skip('the patch tool is not available');
            return;
        }
        assert.equal(result.status, 0, `${file} did not apply:\n${result.stdout}\n${result.stderr}`);
        assert.doesNotMatch(result.stdout, /fuzz|offset/i, `${file} applied only loosely:\n${result.stdout}`);
    });
}
