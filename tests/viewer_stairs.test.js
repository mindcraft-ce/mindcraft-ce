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

test('an unknown named entity with a size still reaches the box fallback mesh', { skip: needsViewerPackages }, () => {
    const { Entities } = require('prismarine-viewer/viewer/lib/entities');
    const scene = { children: [], add(mesh) { this.children.push(mesh); }, remove() {} };
    const entities = new Entities(scene);
    entities.update({ id: 1, name: 'not_a_real_entity', width: 0.6, height: 1.8 });
    assert.ok(entities.entities[1], 'unknown named entity gets a fallback mesh');
    assert.equal(entities.entities[1].isMesh, true);
    assert.equal(entities.entities[1].geometry.type, 'BoxGeometry');
    const unsized = new Entities(scene);
    unsized.update({ id: 2, name: 'not_a_real_entity_without_size' });
    assert.equal(unsized.entities[2], undefined);
});
