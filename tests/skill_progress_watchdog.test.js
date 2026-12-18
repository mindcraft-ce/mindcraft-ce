// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { withAction } from '../src/agent/action_context.js';
import { ActionManager } from '../src/agent/action_runtime.js';
import { ProgressTracker } from '../src/agent/progress.js';
import { reportSkillProgress } from '../src/agent/library/skills.js';

test('skill checkpoints refresh the real action watchdog through ActionManager', () => {
    let now = 0;
    const bot = new EventEmitter();
    const actions = new ActionManager({ bot });
    actions.progress = new ProgressTracker(() => now);
    actions.attachSkillProgress(bot);
    const progressEvents = [];
    bot.on('action_progress', event => progressEvents.push(event));

    const controller = new AbortController();
    const owner = { id: 1, bot, controller, signal: controller.signal, cleanups: new Set() };
    now = 25_000;
    const reported = withAction(owner, () => reportSkillProgress(bot, 'Crafting oak planks (2/4).'));

    assert.equal(reported, true);
    assert.equal(actions.progress.message, 'Crafting oak planks (2/4).');
    assert.equal(actions.progress.updatedAt, now);
    assert.equal(actions.progress.healthy(20_000), true);
    assert.deepEqual(progressEvents, [{
        action: '',
        message: 'Crafting oak planks (2/4).'
    }]);
});

test('an aborted skill cannot refresh the watchdog with phantom progress', () => {
    const bot = new EventEmitter();
    const actions = new ActionManager({ bot });
    actions.attachSkillProgress(bot);
    const progressEvents = [];
    bot.on('action_progress', event => progressEvents.push(event));

    const controller = new AbortController();
    const owner = { id: 2, bot, controller, signal: controller.signal, cleanups: new Set() };
    controller.abort(new Error('Action cancelled'));
    const reported = withAction(owner, () => reportSkillProgress(bot, 'Late completion.'));

    assert.equal(reported, false);
    assert.deepEqual(progressEvents, []);
});

test('the watchdog recognises an active dig only for its estimated duration', () => {
    let now = 0;
    const tracker = new ProgressTracker(() => now);
    const block = { name: 'obsidian', position: { toString: () => '1,2,3' } };
    const bot = {
        targetDigBlock: block,
        digTime: () => 60_000,
        entity: { position: { x: 0, y: 64, z: 0 } }
    };

    tracker.observe(bot);
    now = 30_000;
    tracker.observe(bot);
    assert.equal(tracker.healthy(20_000), true);

    now = 66_000;
    assert.equal(tracker.healthy(20_000), false);
});
