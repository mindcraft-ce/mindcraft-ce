import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { needsViewerPackages } from './helpers/viewer_packages.js';

const { cleanupScreenshots, pruneScreenshots } = needsViewerPackages ? {} : await import('../src/agent/vision/camera.js');

const name = n => `screenshot_2026-12-04T16-00-0${n}-000Z`;

test('legacy vision keeps existing screenshots while native vision enables cleanup', { skip: needsViewerPackages }, async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'screenshot-retention-'));
    t.after(() => rm(dir, {recursive:true, force:true}));
    for (let i=0; i<3; i++) await writeFile(path.join(dir, `${name(i)}.jpg`), 'image');
    await cleanupScreenshots(dir, 1, name(2), false);
    assert.equal((await readdir(dir)).length, 3);
    await cleanupScreenshots(dir, 1, name(2), true);
    assert.deepEqual(await readdir(dir), [`${name(2)}.jpg`]);
});

test('cleanup retains the current and newest generated screenshots, leaving other files alone', { skip: needsViewerPackages }, async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'screenshot-retention-'));
    t.after(() => rm(dir, {recursive:true, force:true}));
    for (let i=0; i<5; i++) await writeFile(path.join(dir, `${name(i)}.jpg`), 'image');
    await writeFile(path.join(dir, 'screenshot_family.jpg'), 'keep');
    await writeFile(path.join(dir, 'notes.txt'), 'keep');
    // Even if the clock moved backwards, the file just captured is protected.
    await pruneScreenshots(dir, 3, name(0));
    assert.deepEqual((await readdir(dir)).sort(), [
        'notes.txt', `${name(0)}.jpg`, `${name(3)}.jpg`, `${name(4)}.jpg`, 'screenshot_family.jpg',
    ].sort());
});

test('zero context images still leaves the current screenshot for legacy vision', { skip: needsViewerPackages }, async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'screenshot-retention-'));
    t.after(() => rm(dir, {recursive:true, force:true}));
    for (let i=0; i<2; i++) await writeFile(path.join(dir, `${name(i)}.jpg`), 'image');
    await pruneScreenshots(dir, 0, name(1));
    assert.deepEqual(await readdir(dir), [`${name(1)}.jpg`]);
});
