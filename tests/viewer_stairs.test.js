import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { needsViewerPackages } from './helpers/viewer_packages.js';

const require = createRequire(import.meta.url);
const Block = require('prismarine-block')('1.21.4');
const { getSectionGeometry } = needsViewerPackages ? {} : require('prismarine-viewer/viewer/lib/models');
const blockStates = needsViewerPackages ? null : require('prismarine-viewer/public/blocksStates/1.21.4.json');

function geometry(stateId) {
    const air = Block.fromStateId(0, 0);
    const target = Block.fromStateId(stateId, 0);
    for (const block of [air, target]) { block.biome = {name:'plains'}; block.isCube = false; }
    const world = {minY: 0, getBlock(pos) {
        const block = pos.x === 0 && pos.y === 0 && pos.z === 0 ? target : air;
        block.position = new Vec3(pos.x,pos.y,pos.z);
        return block;
    }};
    return getSectionGeometry(0,0,0,world,blockStates);
}

test('oak stairs produce visible geometry while air remains empty', { skip: needsViewerPackages }, () => {
    const stair = Block.fromStateId(3000, 0);
    assert.equal(stair.name, 'oak_stairs');
    assert.ok(geometry(3000).positions.length > 0);
    assert.equal(geometry(0).positions.length, 0);
});
