// SPDX-License-Identifier: CC0-1.0
// goToBed sleeps in the nearest bed nobody is in. Java Edition marks a bed taken on its head half only, so
// the bed is picked by its head: the foot of a taken bed says nothing of the sleeper.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { goToBed } from '../src/agent/library/skills.js';

// A Java bed facing east: its foot at `x`, its head one block east.
function javaBed(x, occupied) {
    const half = (part, dx) => ({ name: 'red_bed', position: new Vec3(x + dx, 64, 0),
        getProperties: () => ({ part, occupied: part === 'head' && occupied, facing: 'east' }) });
    return [half('foot', 0), half('head', 1)];
}

// A bot at the origin among `blocks`, which teleports (cheat mode) and records the bed it lies down in.
function botAmong(blocks) {
    const slept = [];
    const bot = {
        output: '', interrupt_code: false, isSleeping: false,
        entity: { position: new Vec3(0.5, 64, 0.5) },
        modes: { isOn: name => name === 'cheat', pause: () => {} },
        chat: () => {},
        // Like mineflayer's: the blocks the predicate takes, nearest first.
        findBlocks: ({ matching, count = 1 }) => blocks.filter(matching)
            .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))
            .slice(0, count).map(b => b.position),
        blockAt: position => blocks.find(b => b.position.equals(position)) ?? null,
        sleep: async bed => { slept.push(bed.position.toString()); },
    };
    return { bot, slept };
}

test('goToBed passes over a bed someone is in, foot and head, for a free one further off', async () => {
    const { bot, slept } = botAmong([...javaBed(2, true), ...javaBed(6, false)]);
    assert.equal(await goToBed(bot), true);
    assert.deepEqual(slept, [new Vec3(7, 64, 0).toString()]);
});

test('with every bed taken, goToBed says it found no bed to sleep in', async () => {
    const { bot, slept } = botAmong(javaBed(2, true));
    assert.equal(await goToBed(bot), false);
    assert.match(bot.output, /Could not find a bed to sleep in\./);
    assert.deepEqual(slept, []);
});

test('a free bed is slept in by its head', async () => {
    const { bot, slept } = botAmong(javaBed(2, false));
    assert.equal(await goToBed(bot), true);
    assert.deepEqual(slept, [new Vec3(3, 64, 0).toString()]);
});
