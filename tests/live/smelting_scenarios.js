// Live smelting scenarios against a real server (no model calls, free to run).
//   node tests/live/smelting_scenarios.js [--port=55940] [--fair=on] [--only=<regex>]
// It needs Node 22, Java and a server jar: set MC_TEST_SERVER_JAR, and MC_TEST_JAVA when Java isn't where the
// fixture looks for it. It runs on the stage (stage.js).
//
// The unit tests run whole smelts against a pretend furnace. These check what only a real server can: that
// the furnace window really takes the input and the fuel, that a furnace really smelts while the bot keeps its
// window shut, that the bot finds its furnace again while it burns, and that what the bot says it smelted is what
// reached its inventory. The server console is the director: it builds each scene, and afterwards the stage reads
// the furnaces back for it (stage.js, `contents`).
//
// Scenes: the glass test (16 sand), fuel from logs made into planks, a carried furnace placed and picked
// back up, a furnace in use left alone for a free one, a furnace cleared, a smelt stopped half way, which
// leaves the furnace working, and gone on with after; a furnace loaded and left, and collected; lava from a
// lava cauldron as the fuel; fuel that is only in the furnace; a bag too full for the glass; a stop just as the
// furnace opens; gear melted down one piece at a time; sand shared between a row of three furnaces; and ore taken to a blast furnace and
// meat to a smoker over a nearer furnace.
//
// By default smelting is on by itself, with fair play and world memory off. --fair=on (or MC_TEST_FAIR=on) runs
// the scenes with both on, and one more: a furnace sealed behind a wall, which the bot can't know of.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Vec3 from 'vec3';
import rootSettings from '../../settings.js';
import { setSettings } from '../../src/agent/settings.js';
import { openStage, delay, GROUND_Y } from './stage.js';
import { readByModel } from '../../src/agent/turn/result.js';

const port = Number(process.argv.find(a => a.startsWith('--port='))?.split('=')[1] || 55940);
const FAIR_PLAY = (process.argv.find(a => a.startsWith('--fair='))?.split('=')[1] ?? process.env.MC_TEST_FAIR) === 'on';
const NAME = 'Smelter';
const ONLY = process.argv.find(a => a.startsWith('--only='))?.split('=')[1];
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
const files = mkdtempSync(path.join(tmpdir(), 'smelting-live-'));
let bot;
try {
    setSettings({ ...rootSettings, ...stage.settings,
        fair_play: FAIR_PLAY ? 'strict' : 'off', world_memory: FAIR_PLAY, smelting: true });
    const { initBot } = await import('../../src/utils/mcdata.js');
    const { ActionManager } = await import('../../src/agent/action_manager.js');
    const { initModes } = await import('../../src/agent/modes.js');
    const { runTogether } = await import('../../src/agent/framework/index.js');
    const { default: worldMemory } = await import('../../src/agent/memory/index.js');
    const { default: fairPlay } = await import('../../src/agent/fairplay/index.js');
    const { default: smeltingModule } = await import('../../src/agent/smelting/index.js');
    const { editionOf } = await import('../../src/agent/edition/index.js');
    const skills = await import('../../src/agent/library/skills.js');
    const world = await import('../../src/agent/library/world.js');

    bot = initBot(NAME);
    bot.on('error', error => console.error('Bot error:', error.message));
    await stage.join(bot);
    const cmd = stage.cmd;

    // The parts of a CE agent that skills and fair play use, without a model behind them.
    const agent = {
        name: NAME, bot, shut_up: true, last_sender: null, blocked_actions: [],
        prompter: { profile: {}, getInitModes: () => ({}) },
        openChat: () => {}, handleMessage: () => {},
        clearBotLogs: () => { bot.output = ''; bot.interrupt_code = false; },
        requestInterrupt: () => {
            bot.interrupt_code = true; bot.stopDigging(); bot.pathfinder.setGoal(null); bot.clearControlStates(); bot.pvp?.stop();
        },
        isIdle: () => !agent.actions.executing,
    };
    agent.actions = new ActionManager(agent);
    initModes(agent);
    // As at a start: the modules are set up together, before any is told of the world.
    const [, fair, smelting] = runTogether([worldMemory, fairPlay, smeltingModule], agent,
        { memoryDir: path.join(files, 'memory'), jobsDir: path.join(files, 'jobs') });
    assert.equal(Boolean(fair), FAIR_PLAY, `fair play is ${FAIR_PLAY ? 'on' : 'off'}`);
    assert.ok(smelting, 'smelting is on');
    // An action's result as the model reads it: with what the modules add in passing (src/agent/turn/result.js).
    const act = async (label, fn) => readByModel(agent, await agent.actions.runAction(label, fn, { timeout: 10 }));
    const counts = () => world.getInventoryCounts(bot);
    const rawBlock = (x, y, z) => bot.blockAt(new Vec3(x, y, z)); // the test may peek; the bot may not
    const rawName = (x, y, z) => rawBlock(x, y, z)?.name;

    /**
     * What is in a furnace, as the server says (stage.js): `[input, fuel, output]`, each 'name xN' or null.
     */
    const holds = async (x, y, z) => (await stage.contents(x, y, z, { slots: 3 })).map(s => (s ? `${s.name} x${s.count}` : null));
    const EMPTY = [null, null, null];

    // A stone floor with its top at y 69 and open air above, the bot in the middle facing east (+x). Each
    // scene starts from this, so one scene's furnaces can't spoil the next.
    async function reset(...gifts) {
        if (bot.currentWindow) bot.closeWindow(bot.currentWindow);
        await cmd('fill -12 56 -12 12 69 12 stone');
        await cmd('fill -12 70 -12 12 80 12 air');
        await cmd('kill @e[type=item]');
        await cmd(`clear ${NAME}`);
        await cmd(`tp ${NAME} 0.5 70 0.5 -90 20`);
        for (const gift of gifts) await cmd(`give ${NAME} ${gift}`);
        await delay(1500);
    }
    /** A furnace on the floor, facing the bot, optionally with something in it already. */
    const furnace = async (x, z, stacks = {}, kind = 'furnace') => {
        await cmd(`setblock ${x} 70 ${z} ${stage.block(kind, { facing: 'west' })}`);
        for (const [slot, text] of Object.entries(stacks)) {
            const [item, count] = text.split(' x');
            await stage.putInSlot(x, 70, z, slot, item, Number(count));
        }
    };
    const settle = () => delay(1200); // for the bot to see what was just built
    /** Has the bot look at a spot, and gives it a moment. */
    const lookAt = async (x, y, z) => { await bot.lookAt(new Vec3(x + 0.5, y + 0.5, z + 0.5), true); await delay(600); };

    // Built from the ground under the middle of the floor, where the server has the world loaded.
    await cmd(`tp ${NAME} 0.5 ${GROUND_Y} 0.5`);
    await delay(1500);
    await stage.freezeDay();
    // Clear skies to the end: rain fills an empty cauldron, and the lava scenes read theirs back empty.
    await cmd('weather clear 1000000');

    // The bot shuts the furnace's window while it works and opens it again for what is done.
    await step('the glass test: 16 sand and coal make 16 glass, the bot finds its furnace again while it burns, and leaves it empty', async () => {
        await reset('sand 16', 'coal 3');
        await furnace(3, 0);
        await settle();
        let sawLit = false;
        const watch = setInterval(() => { if (editionOf(bot.registry).furnaceOf(rawBlock(3, 70, 0))?.lit) sawLit = true; }, 500);
        let result;
        try { result = await act('test:smelt', () => skills.smeltItem(bot, 'sand', 16)); }
        finally { clearInterval(watch); }
        assert.equal(result.status, 'ok', result.text);
        assert.ok(sawLit, 'the furnace was seen burning');
        const have = counts();
        assert.equal(have.glass, 16, JSON.stringify(have));
        assert.equal(have.sand ?? 0, 0);
        assert.equal(have.coal, 1, 'two coal burned and the rest came back');
        assert.deepEqual(await holds(3, 70, 0), EMPTY, 'nothing of the bot\'s left in the furnace');
        assert.equal(bot.currentWindow ?? null, null);
        return { text: result.text.trim() };
    });

    await step('with only logs for fuel, the bot makes planks of one and smelts with them', async () => {
        await reset('sand 4', 'oak_log 2');
        await furnace(3, 0);
        await settle();
        const result = await act('test:smelt', () => skills.smeltItem(bot, 'sand', 4));
        assert.equal(result.status, 'ok', result.text);
        const have = counts();
        assert.equal(have.glass, 4, JSON.stringify(have));
        assert.equal(have.oak_log, 1, 'one log made into planks, the other kept');
        assert.equal(have.oak_planks, 1, 'three planks burned, one left over');
        assert.match(result.text, /made 1 oak_log into oak_planks for fuel/);
        return { text: result.text.trim() };
    });

    await step('with no furnace about, the bot places the one it carries, and picks it back up with its pickaxe', async () => {
        await reset('sand 3', 'coal 1', 'furnace 1', 'stone_pickaxe 1');
        await settle();
        const result = await act('test:smelt', () => skills.smeltItem(bot, 'sand', 3));
        assert.equal(result.status, 'ok', result.text);
        await delay(1000);
        const have = counts();
        assert.equal(have.glass, 3, JSON.stringify(have));
        assert.equal(have.furnace, 1, 'the furnace is back in the bag');
        assert.match(result.text, /placed my furnace at .*picked my furnace back up/);
        return { text: result.text.trim() };
    });

    await step('a furnace in use is left alone, and a free one used', async () => {
        await reset('sand 2', 'coal 1');
        await furnace(2, -1, { 0: 'raw_iron x3' });
        await furnace(4, 2);
        await settle();
        const result = await act('test:smelt', () => skills.smeltItem(bot, 'sand', 2));
        assert.equal(result.status, 'ok', result.text);
        assert.equal(counts().glass, 2);
        assert.deepEqual(await holds(2, 70, -1), ['raw_iron x3', null, null], 'their iron is untouched');
        assert.match(result.text, /furnace at 2, 70, -1 is in use \(3 raw_iron in it\)/);
        return { text: result.text.trim() };
    });

    if (FAIR_PLAY) await step('a furnace sealed inside stone is not known, so the bot says it knows of none', async () => {
        await reset('sand 2', 'coal 1');
        await cmd('fill 5 70 -1 7 72 1 stone');
        await cmd('setblock 6 71 0 furnace');
        await settle();
        const result = await act('test:smelt', () => skills.smeltItem(bot, 'sand', 2));
        assert.notEqual(result.status, 'ok', result.text);
        assert.match(result.text, /There is no furnace nearby that I know of/);
        assert.equal(rawName(6, 71, 0), 'furnace', 'and it is there all the same');
        assert.equal(counts().sand, 2);
        return { text: result.text.trim() };
    });

    await step('clearFurnace takes everything out of a furnace the bot remembers', async () => {
        await reset();
        await furnace(3, 0, { 0: 'raw_iron x3', 2: 'iron_ingot x2' });
        await settle();
        await lookAt(3, 70, 0);
        // Turned away, the furnace is known only from memory: what the bot saw of it, not the world.
        await lookAt(-5, 70, 0);
        await delay(1000);
        const result = await act('test:clear', () => skills.clearNearestFurnace(bot));
        assert.equal(result.status, 'ok', result.text);
        await delay(500);
        assert.equal(counts().raw_iron, 3, result.text);
        assert.equal(counts().iron_ingot, 2, result.text);
        assert.deepEqual(await holds(3, 70, 0), EMPTY);
        return { text: result.text.trim() };
    });

    await step('stopped half way, the bot leaves the furnace working, with no window left open', async () => {
        await reset('sand 8', 'coal 1');
        await furnace(3, 0);
        await settle();
        const running = act('test:smelt', () => skills.smeltItem(bot, 'sand', 8));
        await delay(25000);
        await agent.actions.stop();
        const result = await running;
        assert.notEqual(result.status, 'ok', result.text);
        // A stopped action's result is "Action cancelled", and what it says after that is dropped, so the
        // furnace itself is the check: still loaded and working, with no window left open.
        await delay(2500);
        assert.equal(bot.currentWindow ?? null, null);
        const left = await holds(3, 70, 0);
        assert.match(left[0] ?? '', /^sand x\d+$/, JSON.stringify(left));
        return { text: result.text.trim(), holds: left };
    });

    await step('stopped half way, smelting again goes on with it in the same furnace and finishes', async () => {
        await reset('sand 6', 'coal 1');
        await furnace(3, 0);
        await settle();
        const running = act('test:smelt', () => skills.smeltItem(bot, 'sand', 6));
        await delay(22000);
        await agent.actions.stop();
        await running;
        assert.equal(counts().sand ?? 0, 0, 'its sand is in the furnace');
        const result = await act('test:smelt', () => skills.smeltItem(bot, 'sand', 6));
        assert.equal(result.status, 'ok', result.text);
        assert.match(result.text, /went on with the sand I had left in the furnace at 3, 70, 0/);
        assert.equal(counts().glass, 6, JSON.stringify(counts()));
        assert.deepEqual(await holds(3, 70, 0), EMPTY, 'and left it empty');
        return { text: result.text.trim() };
    });

    await step('loaded and left: the bot walks off, is told when it is done, and collects', async () => {
        await reset('sand 4', 'coal 1');
        await furnace(3, 0);
        await settle();
        const loaded = await act('test:load', () => smelting.loadFurnace(bot, 'sand', 4));
        assert.equal(loaded.status, 'ok', loaded.text);
        assert.match(loaded.text, /put 4 sand and 1 coal in the furnace at 3, 70, 0\. The 4 sand in it will be glass in about 40 seconds/);
        assert.equal(bot.currentWindow ?? null, null);
        // Off doing something else, out of reach of the furnace.
        await cmd(`tp ${NAME} -8.5 70 0.5 90 20`);
        await delay(43000);
        const busy = await act('test:other', async () => {});
        assert.match(busy.message, /The glass in the furnace at 3, 70, 0 should be done \(!collectFurnace\)/, 'told once, in the next result the model reads');
        const collected = await act('test:collect', () => smelting.collectFurnace(bot));
        assert.equal(collected.status, 'ok', collected.text);
        assert.match(collected.text, /From the furnace at 3, 70, 0 I took 4 glass/);
        assert.equal(counts().glass, 4);
        assert.deepEqual(await holds(3, 70, 0), EMPTY);
        return { text: collected.text.trim() };
    });

    await step('a lava farm near: the bot fills its bucket and smelts on the lava, keeping its coal', async () => {
        await reset('sand 4', 'coal 2', 'bucket 1');
        await furnace(3, -1);
        await cmd(`setblock 3 70 1 ${stage.block('lava_cauldron')}`);
        await settle();
        const result = await act('test:smelt', () => skills.smeltItem(bot, 'sand', 4));
        assert.equal(result.status, 'ok', result.text);
        assert.match(result.text, /filled a bucket with lava from the cauldron at 3, 70, 1/);
        await delay(500);
        const have = counts();
        assert.equal(have.glass, 4, JSON.stringify(have));
        assert.equal(have.coal, 2, 'no coal burned');
        assert.equal(have.bucket, 1, 'its bucket came back');
        assert.deepEqual(editionOf(bot.registry).cauldronOf(rawBlock(3, 70, 1)), { liquid: null, full: false }, 'the lava came out of the cauldron');
        assert.deepEqual(await holds(3, 70, -1), EMPTY);
        return { text: result.text.trim() };
    });

    await step('no fuel in its bag, but some in a furnace: the bot uses that, and leaves the rest of it', async () => {
        await reset('sand 2');
        await furnace(2, -1);
        await furnace(4, 2, { 1: 'coal x3' });
        await settle();
        const result = await act('test:smelt', () => skills.smeltItem(bot, 'sand', 2));
        assert.equal(result.status, 'ok', result.text);
        assert.equal(counts().glass, 2);
        assert.equal(counts().coal ?? 0, 0, 'the coal is not the bot\'s');
        assert.deepEqual(await holds(4, 70, 2), [null, 'coal x2', null]);
        return { text: result.text.trim() };
    });

    await step('with room for only a part of the glass, the bot takes that, drops none, and comes back for the rest', async () => {
        await reset('sand 4', 'coal 1');
        await furnace(3, 0);
        await settle();
        const loaded = await act('test:load', () => smelting.loadFurnace(bot, 'sand', 4));
        assert.equal(loaded.status, 'ok', loaded.text);
        await cmd(`give ${NAME} glass 62`);
        await cmd(`give ${NAME} dirt ${35 * 64}`);
        await delay(43000);
        const collect = () => act('test:collect', () => smelting.collectFurnace(bot));
        const part = await collect();
        assert.match(part.text, /I took 2 glass\. 2 glass stayed in it until I have room/);
        const none = await collect();
        assert.match(none.text, /My bag has no room for what is done/);
        await delay(500);
        assert.equal(counts().glass, 64);
        assert.deepEqual(await holds(3, 70, 0), [null, null, 'glass x2'], 'the rest is in the furnace');
        // On the floor of the scene, that is: animals far below leave eggs and the like about.
        const onFloor = Object.values(bot.entities).filter(entity => entity.name === 'item' && entity.position.y > 65);
        assert.equal(onFloor.length, 0, 'and nothing on the ground');
        await cmd(`clear ${NAME} dirt`);
        await delay(500);
        const rest = await collect();
        assert.equal(rest.status, 'ok', rest.text);
        assert.equal(counts().glass, 66);
        assert.deepEqual(await holds(3, 70, 0), EMPTY);
        return { text: part.text.trim() };
    });

    await step('stopped just as the furnace opens, the bot shuts it and plays on', async () => {
        await reset('sand 4', 'coal 1');
        await furnace(3, 0);
        await settle();
        const running = act('test:smelt', () => skills.smeltItem(bot, 'sand', 4));
        await new Promise(resolve => { bot.once('windowOpen', resolve); });
        await agent.actions.stop();
        const stopped = await running;
        assert.notEqual(stopped.status, 'ok', stopped.text);
        await delay(1000);
        assert.equal(bot.currentWindow ?? null, null, 'no window is left open');
        const result = await act('test:smelt', () => skills.smeltItem(bot, 'sand', 4));
        assert.equal(result.status, 'ok', result.text);
        assert.equal(counts().glass, 4);
        return { text: result.text.trim() };
    });

    await step('two iron swords melt down one after the other', async () => {
        await reset('iron_sword 1', 'iron_sword 1', 'coal 2');
        await furnace(3, 0, {}, 'blast_furnace');
        await settle();
        const result = await act('test:smelt', () => skills.smeltItem(bot, 'iron_sword', 2));
        assert.equal(result.status, 'ok', result.text);
        await delay(500);
        assert.equal(counts().iron_nugget, 2, JSON.stringify(counts()));
        assert.deepEqual(await holds(3, 70, 0), EMPTY);
        return { text: result.text.trim() };
    });

    // A row of three furnaces: the sand is shared between them, a coal each, and all three work at once.
    await step('24 sand in a row of three furnaces: 8 in each, done in about a third of the time', async () => {
        await reset('sand 24', 'coal 3');
        for (const z of [-2, 0, 2]) await furnace(3, z);
        await settle();
        const started = Date.now();
        const result = await act('test:smelt', () => skills.smeltItem(bot, 'sand', 24));
        const took = Date.now() - started;
        assert.equal(result.status, 'ok', result.text);
        for (const z of [-2, 0, 2]) assert.match(result.text, new RegExp(`the furnace at 3, 70, ${z}\\b`), result.text);
        assert.match(result.text, /burning 3 coal/, result.text);
        await delay(500);
        const have = counts();
        assert.equal(have.glass, 24, JSON.stringify(have));
        assert.equal(have.coal ?? 0, 0);
        for (const z of [-2, 0, 2]) assert.deepEqual(await holds(3, 70, z), EMPTY, `the furnace at z ${z} is left empty`);
        assert.ok(took < 150000, `three furnaces take about 80 s for 24, one takes 240: ${took} ms`);
        return { text: result.text.trim(), tookMs: took };
    });

    // Ores go to the blast furnace and food to the smoker, though a furnace is nearer: each smelts in half the
    // time. Each opens a window of its own kind, so each is read back as well as the furnace.
    for (const scene of [
        { kind: 'blast_furnace', name: 'blast furnace', input: 'raw_iron', output: 'iron_ingot' },
        { kind: 'smoker', name: 'smoker', input: 'beef', output: 'cooked_beef' },
    ]) {
        await step(`${scene.input} goes to the ${scene.name} over a nearer furnace, and smelts in half the time`, async () => {
            await reset(`${scene.input} 8`, 'coal 1');
            await furnace(3, 0);
            await furnace(4, 2, {}, scene.kind);
            await settle();
            const started = Date.now();
            const result = await act('test:smelt', () => skills.smeltItem(bot, scene.input, 8));
            const took = Date.now() - started;
            assert.equal(result.status, 'ok', result.text);
            assert.ok(result.text.includes(`smelted 8 ${scene.input} into ${scene.output} in the ${scene.name} at 4, 70, 2, burning 1 coal`), result.text);
            await delay(500);
            assert.equal(counts()[scene.output], 8);
            assert.deepEqual(await holds(3, 70, 0), EMPTY, 'the furnace was left alone');
            assert.deepEqual(await holds(4, 70, 2), EMPTY, `the ${scene.name} is left empty`);
            assert.ok(took < 70000, `8 in a ${scene.name} take about 40 s, not 80: ${took} ms`);
            return { text: result.text.trim(), tookMs: took };
        });
    }

} catch (error) {
    console.error(error);
    results.push({ name: 'setup', status: 'failed', error: error.message });
} finally {
    const failed = results.filter(result => result.status === 'failed');
    console.log(JSON.stringify({ summary: 'smelting scenarios', status: failed.length ? 'failed' : 'passed',
        passed: results.length - failed.length, failed: failed.map(result => result.name) }));
    try { bot?.quit(); } catch { /* already gone */ }
    await stage.stop();
    rmSync(files, { recursive: true, force: true });
    process.exit(failed.length ? 1 : 0);
}
