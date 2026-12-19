// The pathfinder opens a door, trapdoor or fence gate on the way only if it counts the block as openable.
// That set was taken from the pathfinder's interactable.json, a list from before cherry, bamboo, mangrove,
// crimson, warped, pale oak and copper doors and gates: a bot walking into one of those dug through it. Every
// one a hand opens is found by its name now, and iron ones, which open only by redstone, are not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

const require = createRequire(import.meta.url);

const flat = (x, y) => y <= 69 ? 'stone' : 'air';

test('every door, trapdoor and fence gate a hand opens is openable, and no iron one', t => {
    const bot = pathfinderBot({ blocks: flat, position: new Vec3(0.5, 70, 0.5) });
    t.after(() => bot.end());
    const movements = new pf.Movements(bot);
    const names = Object.keys(bot.registry.blocksByName).filter(name => /(^|_)(door|trapdoor|fence_gate)$/.test(name));
    const missing = names.filter(name => !name.startsWith('iron_') && !movements.openable.has(bot.registry.blocksByName[name].id));
    assert.deepEqual(missing, []);
    for (const name of ['iron_door', 'iron_trapdoor']) {
        assert.ok(!movements.openable.has(bot.registry.blocksByName[name].id), `${name} counted as openable`);
    }
});

test('a shut cherry door straight on is clicked open, not dug', t => {
    const bot = pathfinderBot({ blocks: flat, position: new Vec3(0.5, 70, 0.5) });
    t.after(() => bot.end());
    const Block = require('prismarine-block')(bot.registry);
    const half = h => Block.fromProperties('cherry_door', { facing: 'west', half: h, hinge: 'left', open: false, powered: false }, 0).stateId;
    bot.world.setBlockStateId(new Vec3(1, 70, 0), half('lower'));
    bot.world.setBlockStateId(new Vec3(1, 71, 0), half('upper'));
    const moves = new pf.Movements(bot).getNeighbors({ x: 0, y: 70, z: 0, remainingBlocks: 0, hash: '0,70,0' });
    const [straight] = moves.filter(move => move.x === 1 && move.y === 70 && move.z === 0);
    assert.ok(straight, 'a step through the doorway');
    assert.deepEqual(straight.toPlace.filter(place => place.useOne).map(place => `${place.x},${place.y},${place.z}`), ['1,70,0']);
    assert.deepEqual(straight.toBreak, []);
});
