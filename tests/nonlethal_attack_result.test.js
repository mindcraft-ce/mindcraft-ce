// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { attackEntity } from '../src/agent/library/skills.js';

test('non-lethal attack returns true after the attack operation completes', async () => {
    const bot = Object.assign(new EventEmitter(), {
        output: '',
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => [] },
        interrupt_code: false,
    });
    const target = { name: 'zombie', position: new Vec3(2, 64, 0) };
    let attacked = null;
    bot.attack = async entity => { attacked = entity; };

    assert.equal(await attackEntity(bot, target, false), true);
    assert.equal(attacked, target);
});

