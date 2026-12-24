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

// A bot whose walk is a cheat-mode teleport, which `onWalk` stands in for.
function walkingBot(onWalk) {
    const hits = [];
    const bot = {
        output: '', interrupt_code: false,
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => [] },
        modes: { isOn: mode => mode === 'cheat' },
        chat: () => onWalk(bot),
        attack: entity => { hits.push(entity.name); },
    };
    return { bot, hits };
}

test('a mob still out of reach after the walk is not swung at, and the bot says so', async () => {
    const { bot, hits } = walkingBot(() => {});
    assert.equal(await attackEntity(bot, { name: 'cow', position: new Vec3(9, 64, 0) }, false), false);
    assert.deepEqual(hits, []);
    assert.match(bot.output, /Could not get close enough to the cow to hit it/);
});

test('a mob that came to the bot while its walk got nowhere is hit', async () => {
    const cow = { name: 'cow', position: new Vec3(9, 64, 0) };
    const { bot, hits } = walkingBot(() => { cow.position = new Vec3(2, 64, 0); });
    assert.equal(await attackEntity(bot, cow, false), true);
    assert.deepEqual(hits, ['cow']);
});

test('a mob that walked off while the bot went to where it had been is not swung at', async () => {
    const cow = { name: 'cow', position: new Vec3(9, 64, 0) };
    const { bot, hits } = walkingBot(walker => { walker.entity.position = cow.position; cow.position = new Vec3(20, 64, 0); });
    assert.equal(await attackEntity(bot, cow, false), false);
    assert.deepEqual(hits, []);
    assert.match(bot.output, /Could not get close enough to the cow to hit it/);
});
