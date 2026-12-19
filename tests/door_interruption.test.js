// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { useDoor } from '../src/agent/library/skills.js';
import { withAction, guardBotActions } from '../src/agent/action_context.js';

// useDoor waits while it walks to the door. Those waits must be cancellable: when another
// command interrupts the action, the door walk has to stop instead of running to completion
// and then starting to walk through the door after the caller has moved on.
function doorBot() {
    const door = { name: 'oak_door', position: new Vec3(3, 64, 0), _properties: { open: true, half: 'lower' } };
    let goalSet = null;
    const bot = {
        output: '',
        pathfinder: {
            setGoal(goal) { goalSet = goal; },
            isMoving: () => false,
        },
        blockAt: () => door,
        lookAt: async () => {},
        activateBlock: async () => {},
        setControlState() {},
    };
    return { bot, getGoal: () => goalSet };
}

test('useDoor stops when its action is interrupted mid-walk', async () => {
    const { bot, getGoal } = doorBot();
    guardBotActions(bot);

    const controller = new AbortController();
    const owner = { bot, signal: controller.signal, cleanups: new Set(), deadline: Infinity };

    // Interrupt shortly after the walk begins, before useDoor finishes.
    setTimeout(() => controller.abort(new Error('interrupted by a newer command')), 50);

    await assert.rejects(
        withAction(owner, () => useDoor(bot, new Vec3(3, 64, 0))),
        /interrupted|cancelled|Action cancelled/i,
        'the interrupted door walk must not complete',
    );
});

test('an interrupted useDoor clears the goal it set', async () => {
    const { bot, getGoal } = doorBot();
    guardBotActions(bot);

    const controller = new AbortController();
    const owner = { bot, signal: controller.signal, cleanups: new Set(), deadline: Infinity };

    setTimeout(() => controller.abort(new Error('interrupted')), 50);

    await assert.rejects(withAction(owner, () => useDoor(bot, new Vec3(3, 64, 0))));
    // The cleanup that cancels the wait must release the pathfinder goal it set.
    assert.equal(getGoal(), null, 'the interrupted walk released its goal');
});
