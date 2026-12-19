// The raw scan of a chunk section that perception's block search runs on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scanSection } from '../../src/agent/perception/block_scan.js';

// An edition that reads a made-up column: each cell's state names the column and the cell, so a read of the
// wrong cell shows. No palettes, so every cell is read.
const column = tag => ({ tag });
const stateOf = (tag, x, y, z) => tag * 100_000 + y * 256 + z * 16 + x;
const edition = {
    sectionSummary: () => null,
    readStateId: (col, pos) => stateOf(col.tag, pos.x, pos.y, pos.z),
};

test('a scan started inside another scan leaves the outer one reading its own cells', () => {
    const wrong = [];
    let visits = 0, nested = false;
    scanSection(edition, column(1), 0, 0, 0, 0, () => true, (x, y, z, stateId) => {
        visits++;
        if (stateId !== stateOf(1, x, y, z)) wrong.push([x, y, z]);
        // Part way through, the caller runs a whole search of another section before going on.
        if (!nested && x === 3 && y === 2 && z === 5) {
            nested = true;
            let inner = 0;
            scanSection(edition, column(2), 0, 0, 0, 0, () => true, (ix, iy, iz, innerState) => {
                inner++;
                assert.equal(innerState, stateOf(2, ix, iy, iz));
            });
            assert.equal(inner, 4096);
        }
    });
    assert.ok(nested);
    assert.equal(visits, 4096);
    assert.deepEqual(wrong, []);
});
