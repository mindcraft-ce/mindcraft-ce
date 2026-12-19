// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { execute } from '../src/agent/modes.js';

function fakeAgent(runAction) {
    return {
        bot: { isAlive: true, health: 20 },
        self_prompter: {
            isActive: () => false,
            stopLoop() {},
        },
        actions: {
            currentActionLabel: null,
            runAction,
        },
    };
}

test('mode active flag is cleared when runAction rejects', async () => {
    const mode = { name: 'test', active: false };
    const agent = fakeAgent(async () => {
        throw new Error('action failed');
    });

    await assert.rejects(execute(mode, agent, async () => {}), /action failed/);
    assert.equal(mode.active, false);
});

test('mode active flag is cleared after successful execution', async () => {
    const mode = { name: 'test', active: false };
    const agent = fakeAgent(async () => ({ message: 'success', interrupted: false }));

    await execute(mode, agent, async () => {});
    assert.equal(mode.active, false);
});
