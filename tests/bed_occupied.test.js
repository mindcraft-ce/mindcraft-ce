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
        // The server moves the bot on a /tp.
        chat: message => {
            const [command, , x, y, z] = message.split(' ');
            if (command === '/tp') bot.entity.position = new Vec3(Number(x), Number(y), Number(z));
        },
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

test('occupied bed feet cannot crowd a free bed out of the search', async () => {
    const occupied = Array.from({length: 32}, (_, i) =>
        javaBed(2 + i % 8 * 2, true).map(block => ({
            ...block, position: block.position.offset(0, 0, Math.floor(i / 8) * 2),
        }))).flat();
    const { bot, slept } = botAmong([...occupied, ...javaBed(25, false)]);
    assert.equal(await goToBed(bot), true);
    assert.deepEqual(slept, [new Vec3(26, 64, 0).toString()]);
});

test('a bed taken while walking is skipped at arrival', async () => {
    const { bot, slept } = botAmong(javaBed(5, false));
    bot.blockAt = () => javaBed(5, true)[1];
    assert.equal(await goToBed(bot), false);
    assert.deepEqual(slept, []);
    assert.match(bot.output, /no longer available/);
});
