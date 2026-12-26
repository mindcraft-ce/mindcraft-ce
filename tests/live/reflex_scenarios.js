// Live scenarios of the tick reflexes against a real server (no model calls, free to run).
//   node tests/live/reflex_scenarios.js [--port=55960] [--fair=on] [--only=<regex>]
// It needs Node 22, Java and a server jar: set MC_TEST_SERVER_JAR, and MC_TEST_JAVA when Java isn't where the
// fixture looks for it. It runs on the stage (stage.js).
//
// The unit tests play the reflexes against pretend mobs. These check what only a real server can: that a shield
// raised by reflex really stops a skeleton's arrows, that the server lets go of it again, that a phantom is really
// hit, that a bot shoved at lava does not end up in it, and that the auto-eat's meal waits for a zombie to be gone.
// Nothing here gives the bot an action or runs its modes: what it does it does by reflex. The module is set up in
// the tick the bot is made in, as a start does, so the pipelines are put on the bot as its plugins come in.
//
// By default fair play and world memory are off; --fair=on runs the same scenes with both on.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Vec3 from 'vec3';
import rootSettings from '../../settings.js';
import { setSettings } from '../../src/agent/settings.js';
import { openStage, delay, waitFor } from './stage.js';

const option = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const port = Number(option('port') || 55960);
const FAIR_PLAY = option('fair') === 'on';
const ONLY = option('only');
const NAME = 'Reflex';
const results = [];
// Every scene starts from a bare floor, so each runs whatever became of the last, and the failures are listed
// at the end.
const step = async (name, fn) => {
    if (ONLY && !new RegExp(ONLY).test(name)) return;
    const started = Date.now();
    let result;
    try {
        const details = await fn();
        result = { name, status: 'passed', durationMs: Date.now() - started, ...(details || {}) };
    } catch (error) {
        result = { name, status: 'failed', durationMs: Date.now() - started, error: error.message };
    }
    results.push(result);
    console.log(JSON.stringify(result));
};

const stage = await openStage({ port });
const files = mkdtempSync(path.join(tmpdir(), 'reflex-live-'));
let bot;
try {
    setSettings({ ...rootSettings, ...stage.settings, fair_play: FAIR_PLAY ? 'strict' : 'off', world_memory: FAIR_PLAY });
    const { initBot } = await import('../../src/utils/mcdata.js');
    const { ActionManager } = await import('../../src/agent/action_manager.js');
    const { initModes } = await import('../../src/agent/modes.js');
    const { runTogether } = await import('../../src/agent/framework/index.js');
    const { default: tickReflexes } = await import('../../src/agent/tick_reflexes/index.js');
    const { default: worldMemory } = await import('../../src/agent/memory/index.js');
    const { default: fairPlay } = await import('../../src/agent/fairplay/index.js');
    const { itemInUse } = await import('../../src/agent/hand.js');

    bot = initBot(NAME);
    bot.on('error', error => console.error('Bot error:', error.message));
    const agent = {
        name: NAME, bot, shut_up: true, last_sender: null, blocked_actions: [],
        prompter: { profile: {}, getInitModes: () => ({}) },
        openChat: () => {}, handleMessage: () => {}, clearBotLogs: () => {}, requestInterrupt: () => {},
        isIdle: () => !agent.actions.executing,
    };
    agent.actions = new ActionManager(agent);
    initModes(agent);
    const [, , fair] = runTogether([tickReflexes, worldMemory, fairPlay], agent, { memoryDir: path.join(files, 'memory') });
    assert.equal(Boolean(fair), FAIR_PLAY, `fair play is ${FAIR_PLAY ? 'on' : 'off'}`);
    await stage.join(bot);
    const cmd = stage.cmd;
    const about = kind => Object.values(bot.entities).filter(entity => entity.name === kind);

    // A stone floor with its top at y 69 and open air above, the bot in the middle facing east (+x), at night, so
    // that nothing burns.
    async function reset(...gifts) {
        bot.clearControlStates();
        await stage.clearEntities();
        await cmd('fill -14 66 -14 14 69 14 stone');
        await cmd('fill -14 70 -14 14 80 14 air');
        await cmd(`clear ${NAME}`);
        await cmd(`effect clear ${NAME}`);
        await cmd(`tp ${NAME} 0.5 70 0.5 -90 0`);
        await cmd(`effect give ${NAME} instant_health 1 10`);
        for (const gift of gifts) await cmd(gift);
        await delay(1500);
    }
    await cmd('difficulty normal');
    await stage.noSpawning();
    await stage.freezeDay();
    await cmd('time set midnight');
    await stage.keepLoaded(-16, -16, 16, 16);

    await step('a skeleton shoots: the shield stops its arrows, and comes down once it is gone', async () => {
        await reset(`item replace entity ${NAME} weapon.offhand with shield`);
        let arrows = 0, hurt = 0, raised = false;
        const shot = entity => { if (entity.name === 'arrow') arrows++; };
        bot.on('entitySpawn', shot);
        const harmed = entity => { if (entity === bot.entity) hurt++; };
        const watch = () => { raised ||= itemInUse(bot) === 'shield'; };
        bot.on('entityHurt', harmed);
        bot.on('physicsTick', watch);
        try {
            await cmd('summon skeleton 9 70 0 {PersistenceRequired:1b,equipment:{mainhand:{id:bow,count:1}}}');
            await waitFor(() => arrows >= 4, 40000, () => `${arrows} arrows were shot`);
            await delay(1500);
            assert.ok(raised, 'the shield went up');
            // The server takes a quarter of a second to count a shield as up: now and then an arrow is there first.
            assert.ok(hurt <= 1, `${hurt} of ${arrows} arrows got through`);
            await cmd('kill @e[type=skeleton]');
            await stage.clearEntities();
            await waitFor(() => itemInUse(bot) === null && !bot.usingHeldItem, 5000, () => `still in use: ${itemInUse(bot)}`);
            return { arrows, hurt };
        } finally { bot.off('entitySpawn', shot); bot.off('entityHurt', harmed); bot.off('physicsTick', watch); }
    });

    await step('a phantom within reach is hit until it is dead, with nothing told to fight it', async () => {
        await reset(`give ${NAME} diamond_sword`);
        await bot.equip(bot.registry.itemsByName.diamond_sword.id, 'hand');
        await cmd('summon phantom 2 71 0 {NoAI:1b,PersistenceRequired:1b}');
        await waitFor(() => about('phantom').length > 0, 5000, () => 'no phantom came');
        await waitFor(() => about('phantom').length === 0, 15000, () => 'the phantom is still there');
    });

    await step('shoved toward a pool of lava, the bot does not end up in it, as it does with the guard off', async () => {
        // One shove, as a mob's blow gives: from 0.6 blocks off it carries the bot over the edge.
        const shove = async () => {
            await reset();
            await cmd('fill 4 69 -3 7 69 3 lava');
            await cmd(`tp ${NAME} 3.4 70 0.5 -90 0`);
            await delay(700);
            bot.entity.velocity.x = 0.4;
            await delay(1500);
            return Number(bot.entity.position.x.toFixed(2));
        };
        const guarded = await shove();
        assert.ok(guarded < 4, `kept out: x ${guarded}`);
        bot.modes.setOn('self_preservation', false);
        let unguarded;
        try { unguarded = await shove(); } finally { bot.modes.setOn('self_preservation', true); }
        assert.ok(unguarded > 4, `the shove is enough to carry it in: x ${unguarded}`);
        await reset();
        await cmd(`effect give ${NAME} fire_resistance 30`);
        return { guarded, unguarded };
    });

    await step('stood in a composter, the bot jumps out of it and lets go of the keys', async () => {
        await reset();
        await cmd(`tp ${NAME} 5.5 70 0.5 -90 0`);
        await cmd('setblock 0 70 0 composter');
        const inside = () => { const { x, y, z } = bot.entity.position; return Math.floor(x) === 0 && Math.floor(z) === 0 && y < 71; };
        let was = false; // it is out again within half a second
        const watch = () => { was ||= inside(); };
        bot.on('physicsTick', watch);
        try {
            await cmd(`tp ${NAME} 0.5 70.2 0.5 -90 0`);
            await waitFor(() => was && !inside() && bot.entity.onGround && !bot.getControlState('jump') && !bot.getControlState('forward'),
                10000, () => `it was${was ? '' : ' never'} in it, and is at ${bot.entity.position}`);
        } finally { bot.off('physicsTick', watch); }
        assert.equal(bot.blockAt(new Vec3(0, 70, 0)).name, 'composter');
        return { at: String(bot.entity.position) };
    });

    await step('a hungry bot does not start a meal beside a zombie, and eats once it is gone', async () => {
        await reset(`give ${NAME} bread 8`);
        await cmd('summon zombie 3 70 0 {NoAI:1b,PersistenceRequired:1b}');
        bot.autoEat.disableAuto();
        await cmd(`effect give ${NAME} hunger 60 60`);
        await waitFor(() => bot.food <= 13, 30000, () => `food is ${bot.food}`);
        await cmd(`effect clear ${NAME} hunger`);
        const hungry = bot.food;
        assert.ok(hungry > 6, `hungry, not starving: ${hungry}`);
        bot.autoEat.setOpts({ priority: 'foodPoints', minHunger: 14, bannedFood: [] });
        bot.autoEat.enableAuto();
        const bread = () => bot.inventory.items().filter(item => item.name === 'bread').reduce((n, item) => n + item.count, 0);
        await delay(6000);
        assert.equal(bread(), 8, 'nothing eaten beside the zombie');
        assert.equal(itemInUse(bot), null, 'and nothing held');
        await stage.clearEntities();
        await waitFor(() => bread() < 8 && bot.food > hungry, 15000, () => `bread ${bread()}, food ${bot.food}`);
        bot.autoEat.disableAuto();
        await waitFor(() => itemInUse(bot) === null, 5000, () => `still in use: ${itemInUse(bot)}`);
        return { food: [hungry, bot.food] };
    });

    const failed = results.filter(result => result.status === 'failed');
    console.log(JSON.stringify({ status: failed.length ? 'failed' : 'passed', steps: results.length, failed: failed.map(result => result.name) }));
    if (failed.length) process.exitCode = 1;
} catch (error) {
    console.error(error);
    console.log(JSON.stringify({ status: 'failed', error: error.message, passedSteps: results.length }));
    process.exitCode = 1;
} finally {
    bot?.quit();
    await stage.stop();
    rmSync(files, { recursive: true, force: true });
}
process.exit();
