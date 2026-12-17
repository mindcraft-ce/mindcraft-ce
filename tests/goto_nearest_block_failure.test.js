// goToNearestBlock no longer reads the dead bot.collect_failed map: a nearby block is still the target.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import registryFactory from 'prismarine-registry';
import rootSettings from '../settings.js';
import * as skills from '../src/agent/library/skills.js';

test('goToNearestBlock ignores stale collect_failed entries and picks the nearest block', async () => {
    const near = new Vec3(-10, 64, 0);
    const far = new Vec3(15, 64, 0);
    const me = { id: 1, type: 'player', username: 'Andy', position: new Vec3(0.5, 64, 0.5) };
    const bot = {
        username: 'Andy', output: '', interrupt_code: false,
        version: rootSettings.minecraft_version,
        registry: registryFactory(rootSettings.minecraft_version),
        entity: me, entities: { 1: me }, players: {},
        modes: { exists: () => false, isOn: () => false, pause() {}, unpause() {} },
        findBlocks: ({ matching, maxDistance = 16, count = 1, point }) => {
            const origin = point ?? bot.entity.position;
            return [near, far].filter(pos => {
                const block = { name: 'oak_log', position: pos };
                return matching(block) && pos.distanceTo(origin) <= maxDistance;
            }).sort((a, b) => a.distanceTo(origin) - b.distanceTo(origin)).slice(0, count);
        },
        blockAt: pos => ([near, far].some(p => p.equals(pos.floored()))
            ? { name: 'oak_log', position: pos.floored() } : null),
        pathfinder: {
            getPathFromTo: function* () { yield { result: { status: 'noPath', path: [] } }; },
            setMovements() {}, setGoal() {}, stop() {},
            goto: () => Promise.reject(Object.assign(new Error('No path to the goal!'), { name: 'NoPath' })),
        },
        // A stale entry from an old failure tracker must not make it skip the nearer block.
        collect_failed: new Map([['-10,64,0', { at: Date.now(), count: 2 }]]),
    };
    const reached = await skills.goToNearestBlock(bot, 'oak_log', 2, 64);
    assert.equal(reached, false, 'the stub pathfinder has no path');
    assert.match(bot.output, /Found oak_log at \(-10, 64, 0\)/);
    assert.doesNotMatch(bot.output, /Found oak_log at \(15, 64, 0\)/);
});
