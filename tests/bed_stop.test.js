// SPDX-License-Identifier: CC0-1.0
// goToBed lies down and waits for morning. On a server where the night only passes when enough players
// sleep, that can last until the morning comes on its own. A stop gets the bot out of bed at once, so the
// next action doesn't start with the bot still lying down, and the sleep reports that it was cut short.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Vec3 from 'vec3';
import { ActionManager } from '../src/agent/action_manager.js';
import { goToBed } from '../src/agent/library/skills.js';

// A bot beside a bed, in a world where the night never ends. `events` records how it gets in and out.
function botBesideABed() {
    const bed = { name: 'red_bed', position: new Vec3(2, 64, 0), getProperties: () => ({ part: 'head', occupied: false, facing: 'east' }) };
    const events = [];
    const bot = Object.assign(new EventEmitter(), {
        output: '', interrupt_code: false, isSleeping: false,
        entity: { position: new Vec3(0.5, 64, 0.5) },
        modes: { isOn: name => name === 'cheat', pause: () => {} },
        chat: () => {},
        findBlocks: ({ matching, count = 1 }) => [bed].filter(matching).slice(0, count).map(b => b.position),
        blockAt: position => (position.equals(bed.position) ? bed : null),
        sleep: async () => { events.push('sleep'); bot.isSleeping = true; },
        wake: async () => { events.push('wake'); bot.isSleeping = false; },
    });
    return { bot, events };
}

function manager(bot) {
    const agent = { bot, clearBotLogs: () => { bot.output = ''; bot.interrupt_code = false; },
        requestInterrupt: () => { bot.interrupt_code = true; } };
    return new ActionManager(agent);
}

const until = async (check, ms = 2000) => {
    const end = Date.now() + ms;
    while (!check() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 10));
};

test('a stop gets the bot out of bed, and the sleep reports it was cut short', async () => {
    const { bot, events } = botBesideABed();
    const actions = manager(bot);
    let slept;
    const running = actions.runAction('sleep', async () => { slept = await goToBed(bot); return slept; });
    try {
        await until(() => bot.isSleeping);
        assert.deepEqual(events, ['sleep']);
        await actions.stop();
        assert.equal((await running).status, 'cancelled');
        assert.equal(bot.isSleeping, false, 'out of bed as soon as the action stopped');
        assert.deepEqual(events, ['sleep', 'wake']);
        await until(() => slept !== undefined);
        assert.equal(slept, false, 'the sleep itself ended, and says it was cut short');
        assert.deepEqual(events, ['sleep', 'wake'], 'woken once');
    } finally {
        bot.isSleeping = false; // morning, so a sleep that ignored the stop still ends with the test
    }
});

test('a sleep that ends with the morning reports success and does not wake the bot again', async () => {
    const { bot, events } = botBesideABed();
    const actions = manager(bot);
    const running = actions.runAction('sleep', () => goToBed(bot));
    await until(() => bot.isSleeping);
    bot.isSleeping = false; // morning
    const result = await running;
    assert.equal(result.status, 'ok');
    assert.match(result.message, /You have woken up\./);
    assert.deepEqual(events, ['sleep']);
});
