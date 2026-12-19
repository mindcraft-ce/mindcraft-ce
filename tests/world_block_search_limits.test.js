// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';
import * as world from '../src/agent/library/world.js';

function captureSearch(distance, count) {
    let options;
    const bot = {
        findBlocks(value) {
            options = value;
            return [];
        },
    };
    world.getNearestBlocksWhere(bot, () => true, distance, count);
    return options;
}

test('caps synchronous block searches to bounded distance and result counts', () => {
    const options = captureSearch(512, 10000);
    assert.equal(options.maxDistance, 128);
    assert.equal(options.count, 4000);
});

test('preserves smaller valid block-search requests', () => {
    const options = captureSearch(32, 12);
    assert.equal(options.maxDistance, 32);
    assert.equal(options.count, 12);
});

test('clamps zero and negative search arguments to their minimum valid bounds', () => {
    const options = captureSearch(-4, -20);
    assert.equal(options.maxDistance, 1);
    assert.equal(options.count, 1);
});

test('uses safe defaults for non-finite search arguments', () => {
    const options = captureSearch(Number.POSITIVE_INFINITY, Number.NaN);
    assert.equal(options.maxDistance, 8);
    assert.equal(options.count, 4000);
});
