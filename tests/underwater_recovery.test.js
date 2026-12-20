// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { escapeSpawnWater, isUnderwaterSpawn } from '../src/utils/spawn_safety.js';
import { withAction } from '../src/agent/action_context.js';

function makeBot({ submerged = true, headUnavailable = false } = {}) {
    const jumpStates = [];
    const goals = [];
    const bot = {
        entity: { position: new Vec3(0.5, 56, 0.5), isInWater: submerged },
        pathfinder: { setGoal: goal => goals.push(goal) },
        clearControlStates() {},
        blockAt(position) {
            if (headUnavailable && position.y > 56) return null;
            return { name: submerged && position.y > 56 ? 'water' : 'air' };
        },
        setControlState(control, enabled) {
            if (control !== 'jump') return;
            jumpStates.push(enabled);
            if (enabled) {
                submerged = false;
                bot.entity.isInWater = false;
            }
        },
        getJumpStates: () => jumpStates,
        getGoals: () => goals,
    };
    return bot;
}

test('detects a water block above the bot even when Mineflayer water state is unavailable', () => {
    const bot = makeBot();
    bot.entity.isInWater = false;
    assert.equal(isUnderwaterSpawn(bot), true);
});

test('uses Mineflayer water state when the head cell contains a water plant', () => {
    const bot = makeBot();
    bot.blockAt = () => ({ name: 'seagrass' });
    bot.entity.isInWater = true;
    assert.equal(isUnderwaterSpawn(bot), true);
});

test('uses Mineflayer water state for a waterlogged head block', () => {
    const bot = makeBot();
    bot.blockAt = () => ({ name: 'oak_slab', getProperties: () => ({ waterlogged: true }) });
    bot.entity.isInWater = true;
    assert.equal(isUnderwaterSpawn(bot), true);
});

test('falls back to Mineflayer water state when the head block is not loaded', () => {
    const bot = makeBot({ headUnavailable: true });
    assert.equal(isUnderwaterSpawn(bot), true);
});

test('recognises a bubble column as an underwater head block', () => {
    const bot = makeBot();
    bot.blockAt = () => ({ name: 'bubble_column' });
    bot.entity.isInWater = false;
    assert.equal(isUnderwaterSpawn(bot), true);
});

test('does not treat shallow water with a clear air head as submerged', () => {
    // isInWater can be momentarily true (shallow water, or a cell not yet loaded)
    // while the head block is plainly air; that is not a submerged spawn.
    const bot = makeBot({ submerged: true });
    bot.blockAt = () => ({ name: 'air' });
    bot.entity.isInWater = true;
    assert.equal(isUnderwaterSpawn(bot), false);
});

test('does not start recovery when the bot is already clear of water', async () => {
    const bot = makeBot({ submerged: false });
    assert.deepEqual(await escapeSpawnWater(bot), { recovered: false, elapsedMs: 0 });
    assert.deepEqual(bot.getJumpStates(), []);
    assert.deepEqual(bot.getGoals(), []);
});

test('cancels the active path and swims until the head is clear', async () => {
    const bot = makeBot();
    const result = await escapeSpawnWater(bot, { timeoutMs: 200, pollIntervalMs: 1 });
    assert.equal(result.recovered, true);
    assert.deepEqual(bot.getGoals(), [null]);
    assert.deepEqual(bot.getJumpStates(), [true, false]);
    assert.equal(isUnderwaterSpawn(bot), false);
});

test('spawn recovery can take control after the previous action was aborted', async () => {
    const bot = makeBot();
    const controller = new AbortController();
    controller.abort(new Error('Previous action cancelled'));
    const owner = { bot, signal: controller.signal, cleanups: new Set() };

    const result = await withAction(owner, () =>
        escapeSpawnWater(bot, { timeoutMs: 200, pollIntervalMs: 1 })
    );

    assert.equal(result.recovered, true);
    assert.deepEqual(bot.getJumpStates(), [true, false]);
});

test('releases jump after a recovery timeout', async () => {
    const bot = makeBot({ headUnavailable: true });
    // Keep the simulated water state active until after the bounded attempt.
    bot.setControlState = (control, enabled) => {
        if (control === 'jump') bot.getJumpStates().push(enabled);
    };
    await assert.rejects(
        escapeSpawnWater(bot, { timeoutMs: 5, pollIntervalMs: 1 }),
        /remained underwater/
    );
    assert.deepEqual(bot.getGoals(), [null]);
    assert.deepEqual(bot.getJumpStates(), [true, false]);
});

test('validates recovery timeout settings', async () => {
    const bot = makeBot();
    await assert.rejects(escapeSpawnWater(bot, { timeoutMs: 0 }), /must be positive/);
});

test('releases jump when the action is interrupted during recovery', async () => {
    const bot = makeBot();
    bot.setControlState = (control, enabled) => {
        if (control !== 'jump') return;
        bot.getJumpStates().push(enabled);
        if (enabled) bot.interrupt_code = true;
    };
    bot.interrupt_code = false;
    const result = await escapeSpawnWater(bot, { timeoutMs: 100, pollIntervalMs: 1 });
    assert.equal(result.interrupted, true);
    assert.deepEqual(bot.getJumpStates(), [true, false]);
});
