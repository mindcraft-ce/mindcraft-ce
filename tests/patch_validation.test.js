// Patch files stay applicable: hunk counts match, the new patches land on the right packages, and the
// viewer/physics patches dry-run cleanly against pristine package files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

function runDryRun(patchFile, cwd) {
    const result = spawnSync('patch', ['-p2', '--dry-run', '-i', patchFile], { cwd, encoding: 'utf8' });
    if (result.error?.code === 'ENOENT') return null;
    assert.equal(result.status, 0, `${path.basename(patchFile)} did not apply:\n${result.stdout}\n${result.stderr}`);
    return result;
}

test('viewer and physics patches dry-run against pristine package files', t => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ce-patch-dry-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));

    // Viewer: normalize the installed file to pristine before the new viewer.js hunk.
    const viewerPatch = patchText('prismarine-viewer+1.33.0.patch');
    const viewerStart = viewerPatch.indexOf('diff --git a/node_modules/prismarine-viewer/viewer/lib/viewer.js');
    const viewerEnd = viewerPatch.indexOf('diff --git a/node_modules/prismarine-viewer/viewer/lib/worker.js', viewerStart);
    assert.ok(viewerStart >= 0 && viewerEnd > viewerStart);
    const viewerDir = path.join(dir, 'prismarine-viewer', 'viewer', 'lib');
    mkdirSync(viewerDir, { recursive: true });
    let viewerSource = readFileSync('node_modules/prismarine-viewer/viewer/lib/viewer.js', 'utf8');
    viewerSource = viewerSource.replace('constructor (renderer, numWorkers = 4)', 'constructor (renderer)')
        .replace('new WorldRenderer(this.scene, numWorkers)', 'new WorldRenderer(this.scene)');
    writeFileSync(path.join(viewerDir, 'viewer.js'), viewerSource);
    const viewerHunk = path.join(dir, 'viewer.patch');
    writeFileSync(viewerHunk, viewerPatch.slice(viewerStart, viewerEnd));
    runDryRun(viewerHunk, dir);

    // Physics: one file, normalized if an install had already applied the patch.
    const physicsDir = path.join(dir, 'prismarine-physics');
    mkdirSync(physicsDir, { recursive: true });
    let physicsSource = readFileSync('node_modules/prismarine-physics/index.js', 'utf8');
    physicsSource = physicsSource.replace(/\n  \/\/ the other vines the game lets a player climb:[\s\S]*?const otherVineIds = new Set\(\[[\s\S]*?\]\)\n/, '\n')
        .replace('if (block.type === ladderId || block.type === vineId || otherVineIds.has(block.type)) { return true }',
            'if (block.type === ladderId || block.type === vineId) { return true }');
    writeFileSync(path.join(physicsDir, 'index.js'), physicsSource);
    runDryRun(path.join(patchDir, 'prismarine-physics+1.11.1.patch'), dir);
});

test('pathfinder patch dry-runs against pristine package files', t => {
    const old = spawnSync('git', ['show', '0192aeb:patches/mineflayer-pathfinder+2.4.5.patch'], { encoding: 'utf8' });
    if (old.error?.code === 'ENOENT' || old.status !== 0 || !old.stdout.trim()) {
        t.skip('git baseline patch unavailable');
        return;
    }
    const dir = mkdtempSync(path.join(tmpdir(), 'ce-pathfinder-dry-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    cpSync('node_modules/mineflayer-pathfinder', path.join(dir, 'mineflayer-pathfinder'), { recursive: true });
    const oldPatch = path.join(dir, 'old-pathfinder.patch');
    writeFileSync(oldPatch, old.stdout);
    const reverted = spawnSync('patch', ['-p2', '-R', '-i', oldPatch], { cwd: dir, encoding: 'utf8' });
    if (reverted.error?.code === 'ENOENT') {
        t.skip('patch tool unavailable');
        return;
    }
    assert.equal(reverted.status, 0, `could not reconstruct pristine pathfinder:\n${reverted.stdout}\n${reverted.stderr}`);
    runDryRun(path.join(patchDir, 'mineflayer-pathfinder+2.4.5.patch'), dir);
});
