import assert from 'node:assert/strict';
import { test } from 'node:test';
import { choosePatches, patchedPackage } from '../patches/apply.js';

test('a patch file names its package, scoped or not', () => {
    assert.equal(patchedPackage('prismarine-viewer+1.33.0.patch'), 'prismarine-viewer');
    assert.equal(patchedPackage('mineflayer-pathfinder+2.4.5.patch'), 'mineflayer-pathfinder');
    assert.equal(patchedPackage('@scope+thing+1.0.0.patch'), '@scope/thing');
});

test('only the patch of an optional package left out of the install is passed over', () => {
    const files = ['mineflayer+4.39.0.patch', 'prismarine-viewer+1.33.0.patch', 'protodef+1.19.0.patch'];
    const optional = ['prismarine-viewer', 'canvas'];
    assert.deepEqual(choosePatches(files, optional, () => true), { apply: files, skip: [] }, 'everything installed');
    assert.deepEqual(choosePatches(files, optional, name => name !== 'prismarine-viewer'),
        { apply: ['mineflayer+4.39.0.patch', 'protodef+1.19.0.patch'], skip: ['prismarine-viewer+1.33.0.patch'] });
    assert.deepEqual(choosePatches(files, optional, name => name !== 'protodef').skip, [],
        'a required package that is missing still has its patch tried, and the install fails on it');
});
