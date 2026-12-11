// goToBed lies down and waits for morning. On a server where the night only passes when enough players
// sleep, that can last until the morning comes on its own. A stop gets the bot out of bed at once, so the
// next action doesn't start with the bot still lying down, and the sleep reports that it was cut short.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Vec3 from 'vec3';
import { ActionManager } from '../src/agent/action_manager.js';
import { goToBed } from '../src/agent/library/skills.js';
import { guardBotActions } from '../src/agent/action_context.js';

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

// As mineflayer does it: bot.sleep() clicks the bed and waits for the server to say the bot is asleep, and every
// sleep still waiting resolves on that one message. Getting up is a request too: the bot stays in bed until the
// server answers it. The bot is guarded the way every real bot is once it spawns, and `events` also records
// the modes a sleep pauses once it is in bed.
function botWaitingForTheServer() {
    const { bot, events } = botBesideABed();
    bot.sleep = () => { events.push('sleep'); return new Promise(resolve => bot.once('sleep', resolve)); };
    bot.wake = async () => { if (!bot.isSleeping) throw new Error('already awake'); events.push('wake'); };
    bot.modes.pause = name => events.push(`pause ${name}`);
    const server = {
        putsToBed: () => { bot.isSleeping = true; bot.emit('sleep'); },
        getsUp: () => { bot.isSleeping = false; },
    };
    guardBotActions(bot);
    return { bot, events, server };
}

const ticks = () => new Promise(resolve => setTimeout(resolve, 50));

test('a sleep stopped before the server answers does not wake a newer sleep', async () => {
    const { bot, events, server } = botWaitingForTheServer();
    const actions = manager(bot);
    const first = actions.runAction('sleep', () => goToBed(bot));
    await until(() => events.length === 1);
    await actions.stop();
    assert.equal((await first).status, 'cancelled');
    const second = actions.runAction('sleep', () => goToBed(bot));
    try {
        await until(() => events.length === 2);
        assert.deepEqual(events, ['sleep', 'sleep']);
        server.putsToBed(); // answers both: the stopped sleep's late answer, and the newer sleep's
        await ticks();
        assert.deepEqual(events, ['sleep', 'sleep', 'pause unstuck'], 'the stopped sleep left the newer one in bed');
        assert.equal(actions.executing, true, 'the newer sleep is still going');
        await actions.stop();
        assert.deepEqual(events, ['sleep', 'sleep', 'pause unstuck', 'wake'], 'the newer sleep gets up when it is stopped itself');
        assert.equal((await second).status, 'cancelled');
    } finally {
        server.getsUp();
    }
});

test('a sleep stopped before the server answers gets up when the answer comes late', async () => {
    const { bot, events, server } = botWaitingForTheServer();
    const actions = manager(bot);
    const first = actions.runAction('sleep', () => goToBed(bot));
    await until(() => events.length === 1);
    await actions.stop();
    assert.equal((await first).status, 'cancelled');
    let release;
    const next = actions.runAction('wait', () => new Promise(resolve => { release = resolve; }));
    try {
        await until(() => actions.executing);
        server.putsToBed(); // the stopped sleep's answer, after the next action began
        await ticks();
        assert.deepEqual(events, ['sleep', 'wake'], 'the bed the stopped sleep got into is left once, and the next action keeps its modes');
    } finally {
        release?.();
        await next;
        server.getsUp();
    }
});

test('a stop that lands as the server answers gets the bot up once', async () => {
    const { bot, events, server } = botWaitingForTheServer();
    const actions = manager(bot);
    const running = actions.runAction('sleep', () => goToBed(bot));
    try {
        await until(() => events.length === 1);
        server.putsToBed();
        const stopping = actions.stop(); // before the sleep has heard the answer
        assert.deepEqual(events, ['sleep', 'wake'], 'up as the action is let go');
        await stopping;
        assert.equal((await running).status, 'cancelled');
        await ticks();
        assert.deepEqual(events, ['sleep', 'wake'], 'and only once');
    } finally {
        server.getsUp();
    }
});
