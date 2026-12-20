// Live world-memory scenarios against a real server (no model calls, free to run).
//   node tests/live/memory_scenarios.js [--port=55924]
// It needs Node 22, Java and a server jar: set MC_TEST_SERVER_JAR, and MC_TEST_JAVA when Java isn't where the
// fixture looks for it. It runs on the stage (stage.js).
//
// The unit tests check each layer on hand-built worlds with a stand-in bot. These check what only a real
// server can: real chunk data, a door and a bed with both their halves, a real double chest, a sign a
// player wrote, a real container window, the bot's real movement. World memory and fair play are set up
// together, as an agent's start sets them up, and the checks are of what the model is told. The server console builds each
// scene and moves the bot about, so the bot never needs a command or operator rights itself.
// One scenario waits a minute on purpose: a change counts as news only when the bot had not seen the spot
// for that long, and what changes in front of it counts as seen.
//
// MC_TEST_FAIR=off (or --fair=off) runs the scenes with fair play off, when memory still records only what
// was in view.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Vec3 from 'vec3';
import rootSettings from '../../settings.js';
import { setSettings } from '../../src/agent/settings.js';
import { openStage, delay, waitFor } from './stage.js';
import { recorderOf, storeOf } from '../../src/agent/memory/handle.js';

const option = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const port = Number(option('port') || 55924);
const FAIR_PLAY = (option('fair') ?? process.env.MC_TEST_FAIR) === 'off' ? 'off' : 'strict';
const NAME = 'Rememberer';
const results = [];
const step = async (name, fn) => {
    const started = Date.now();
    const details = await fn();
    const result = { name, status: 'passed', durationMs: Date.now() - started, ...(details || {}) };
    results.push(result);
    console.log(JSON.stringify(result));
};

// A stone platform in the air, its top at y 69, with the bot in the middle at 0, 70, 0, and on it:
const CHEST = [[4, 70, 0], [5, 70, 0]];   // east: a double chest
const DOOR = [-2, 70, -6];                // north: a door standing by itself, the cell of its lower half
const BED = [-3, 70, 3];                  // south-west: a bed
const WHEAT = [-5, 70, -4];               // north-west: one young wheat plant on farmland
const SIGN = [-6, 70, 6];                 // south-west: a sign

// A box of stone round the bot's body where it stands in the middle, which hides everything else from it: the
// lid and the four sides, then a column at each corner. It comes down in the opposite order. The sides hide the
// corner columns from inside, so a corner stands only while the sides do, and the bot never sees one: stone it
// had not seen put there would be news to it.
const column = ([x, z]) => [[x, 70, z], [x, 72, z]];
const BOX = [[[0, 72, 0], [0, 72, 0]], ...[[-1, 0], [1, 0], [0, -1], [0, 1]].map(column), ...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(column)];

const stage = await openStage({ port });
let bot;
try {
    setSettings({ ...rootSettings, ...stage.settings, fair_play: FAIR_PLAY, world_memory: true });
    const { initBot } = await import('../../src/utils/mcdata.js');
    const { ActionManager } = await import('../../src/agent/action_manager.js');
    const { initModes } = await import('../../src/agent/modes.js');
    const { runTogether } = await import('../../src/agent/framework/index.js');
    const { default: worldMemory } = await import('../../src/agent/memory/index.js');
    const { default: fairPlay } = await import('../../src/agent/fairplay/index.js');
    const { getCommand } = await import('../../src/agent/commands/index.js');
    const { readByModel } = await import('../../src/agent/turn/result.js');
    const skills = await import('../../src/agent/library/skills.js');
    const { propsOfState } = await import('../../src/agent/memory/block_state.js');

    bot = initBot(NAME);
    bot.on('error', error => console.error('Bot error:', error.message));
    await stage.join(bot);
    const cmd = stage.cmd;
    const fill = (a, b, block) => cmd(`fill ${a.join(' ')} ${b.join(' ')} ${block}`);
    const set = (cell, block) => cmd(`setblock ${cell.join(' ')} ${block}`);
    const box = async block => { for (const [a, b] of block === 'air' ? [...BOX].reverse() : BOX) await fill(a, b, block); };
    await stage.noSpawning();
    await stage.freezeDay();

    // The platform and what stands on it.
    await fill([-20, 69, -20], [20, 69, 20], 'stone');
    await fill([-20, 70, -20], [20, 80, 20], 'air');
    await stage.doubleChest(...CHEST[0]);
    await stage.putInSlot(...CHEST[0], 0, 'iron_ingot', 30);
    await stage.putInSlot(...CHEST[0], 5, 'bread', 6);
    await stage.door(...DOOR);
    await stage.bed(...BED);
    await set([WHEAT[0], WHEAT[1] - 1, WHEAT[2]], 'farmland');
    await set(WHEAT, 'wheat');
    await stage.sign(...SIGN);
    // A sign's text is a player's to write: the test writes it with the bot's own hands, standing in front
    // of it, before memory is watching. A server takes a sign's text only from a player it opened the sign
    // for, so the bot clicks the sign first, as a player does.
    await cmd(`tp ${NAME} ${SIGN[0] + 0.5} 70 ${SIGN[2] + 2.5} 180 0`);
    await delay(1500);
    {
        const sign = bot.blockAt(new Vec3(...SIGN));
        const opened = once(bot, 'signOpen');
        await bot.lookAt(sign.position.offset(0.5, 0.5, 0.5), true);
        await bot.activateBlock(sign);
        await Promise.race([opened, delay(5000).then(() => { throw new Error('The server never opened the sign'); })]);
        bot.updateSign(sign, 'Iron\nin the east');
        await delay(800);
    }
    await cmd(`tp ${NAME} 0.5 70 0.5 -90 0`);
    await delay(1500);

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
    const memoryDir = mkdtempSync(path.join(tmpdir(), 'memory-live-'));
    // As at a start: the agent's modules are set up before any is told of the world, so that memory records
    // under fair play's rules and fair play sees with memory's perception.
    const [handle, fair] = runTogether([worldMemory, fairPlay], agent, { memoryDir });
    assert.ok(storeOf(agent), 'world memory is on');
    assert.equal(Boolean(fair), FAIR_PLAY !== 'off', `fair play is ${FAIR_PLAY}`);
    const memory = () => storeOf(agent);
    // What an action's result reads as to the model: the result, with what the modules add in passing.
    const act = async (label, fn) => readByModel(agent, await agent.actions.runAction(label, fn, { timeout: 1 }));
    const recall = what => getCommand('!recall', agent).perform(agent, what);
    /** Lets the recorder finish the look-around it is in, and any it starts right after. */
    const settled = async () => { await delay(400); await waitFor(() => !recorderOf(agent).busy, 20000, () => 'the look-around never finished'); await delay(300); };
    const cellsOf = thing => [thing, thing.also].filter(Boolean).map(p => [p.x, p.y, p.z].join(',')).sort();
    const walkTo = (x, y, z) => act('test:walk', () => skills.goToPosition(bot, x, y, z, 0));
    /** Puts the bot in the exact middle of the platform, facing east: a walk can end a little off it. */
    const toMiddle = async () => { await cmd(`tp ${NAME} 0.5 70 0.5 -90 0`); await delay(1000); };

    await delay(1500);
    await settled();

    await step('what is in view is remembered from real chunk data, and what is buried is not', () => {
        const cells = memory().cells;
        assert.equal(cells.read(3, 69, 3), 'stone', 'the platform it stands on');
        assert.equal(cells.read(3, 70, 3), 'air', 'the air just above it was seen empty');
        assert.equal(cells.read(0, 60, 0), null, 'nothing under the platform was seen');
        assert.equal(memory().scope.endsWith('/overworld'), true);
    });

    await step('a real double chest is one thing, and it makes a place', () => {
        const things = memory().things;
        assert.equal(things.count('chest'), 1, 'the two halves are one chest');
        const chest = things.get(...CHEST[1]);
        assert.equal(chest?.kind, 'container', JSON.stringify(chest));
        assert.deepEqual(cellsOf(chest), CHEST.map(String), 'with its other half');
        const places = getCommand('!places', agent).perform(agent);
        assert.match(places, /an unnamed site near [^\n]*chest 1/, places);
        return { state: chest.state };
    });

    await step('the door and the bed are each one thing', () => {
        const things = memory().things;
        const door = things.get(...DOOR);
        assert.equal(door?.kind, 'passage', `door: ${JSON.stringify(door)}`);
        assert.equal(door.name, 'oak_door');
        assert.deepEqual(cellsOf(door), [String(DOOR), String([DOOR[0], DOOR[1] + 1, DOOR[2]])], 'both halves');
        assert.equal(things.count('oak_door'), 1);
        const bed = things.get(...BED);
        assert.equal(bed?.kind, 'bed', `bed: ${JSON.stringify(bed)}`);
        assert.equal(bed.name, 'red_bed');
        assert.equal(cellsOf(bed).length, 2, 'both halves');
        assert.equal(things.count('red_bed'), 1);
        return { door: door.state, bed: bed.state };
    });

    await step('the wheat is a field, with one plant that is not ripe', () => {
        const fields = memory().things.fieldsNear({ x: WHEAT[0], y: WHEAT[1], z: WHEAT[2] }, { maxDistance: 16 });
        assert.ok(fields.some(field => field.crop === 'wheat' && field.count === 1 && field.ripe === 0), JSON.stringify(fields));
    });

    await step('the sign is remembered with what it says, as a player wrote it', () => {
        const sign = memory().things.get(...SIGN);
        assert.equal(sign?.kind, 'sign', JSON.stringify(sign));
        assert.equal(sign.text, 'Iron / in the east');
    });

    await step('walled in, the bot still knows the door, as it last saw it', async () => {
        await toMiddle();
        await settled();
        await box('stone');
        await delay(1000);
        try {
            handle.perception.invalidate();
            const top = handle.perception.blockAt(new Vec3(DOOR[0], DOOR[1] + 1, DOOR[2]));
            assert.ok(top?.rememberedAt, 'the upper half comes from memory, not from the world');
            assert.equal(top.name, 'oak_door');
            assert.equal(propsOfState(bot.registry, top.stateId).half, 'upper');
            const bottom = handle.perception.blockAt(new Vec3(...DOOR));
            assert.ok(bottom?.rememberedAt, 'and the lower half');
            assert.equal(propsOfState(bot.registry, bottom.stateId).half, 'lower');
        } finally {
            await box('air');
            await delay(800);
            await settled();
        }
    });

    await step('a full look-around fits in a few short slices', async () => {
        // Force a fresh look and time it with no budget, then again in the 4 ms slices the bot really uses.
        bot.emit('blockUpdate', null, { position: bot.entity.position });
        const started = performance.now();
        recorderOf(agent).tick({ budgetMs: Infinity });
        const whole = performance.now() - started;
        assert.equal(recorderOf(agent).busy, false);
        bot.emit('blockUpdate', null, { position: bot.entity.position });
        let slices = 0, longest = 0;
        do {
            const t = performance.now();
            recorderOf(agent).tick({ budgetMs: 4 });
            longest = Math.max(longest, performance.now() - t);
            slices++;
        } while (recorderOf(agent).busy && slices < 500);
        assert.equal(recorderOf(agent).busy, false, 'the look-around finished');
        assert.ok(longest < 40, `one slice took ${longest.toFixed(1)} ms`);
        return { wholeLookMs: Number(whole.toFixed(1)), slices, longestSliceMs: Number(longest.toFixed(1)) };
    });

    await step('it opens the chest, walks away, and still knows what was inside', async () => {
        await walkTo(2, 70, 0);
        const container = await bot.openContainer(bot.blockAt(new Vec3(...CHEST[0])));
        await delay(400);
        container.close();
        await delay(400);
        assert.deepEqual(memory().things.get(...CHEST[0]).contents.items, { iron_ingot: 30, bread: 6 });
        await walkTo(-14, 70, 0);
        const iron = recall('iron');
        assert.match(iron, /^IN CONTAINERS YOU LOOKED INTO\n- chest at [45], 70, 0: iron_ingot 30 \(looked .*\), 1\d blocks east, about \d+ seconds on foot by a way you know/, iron);
        return { recall: iron.split('\n')[1] };
    });

    await step('walking laid a trail it can route back along', () => {
        const trail = memory().trail;
        const from = trail.nearest(bot.entity.position, { maxDistance: 6 });
        const to = trail.nearest({ x: 2, y: 70, z: 0 }, { maxDistance: 6 });
        const route = trail.route(from.id, to.id);
        assert.ok(route, 'no route back to the chest');
        // How many crumbs that is depends on where the bot's jumps land. What holds for any walk is that no two
        // in a row are so far apart (twice the join radius) that a walk across the gap would miss them both.
        assert.ok(route.points.length >= 3, `only ${route.points.length} crumbs on the way back`);
        const longest = Math.max(...route.points.slice(1).map((p, i) => Math.hypot(p.x - route.points[i].x, p.y - route.points[i].y, p.z - route.points[i].z)));
        assert.ok(longest <= 5.1, `${longest.toFixed(1)} blocks between two crumbs`);
        return { crumbs: trail.size, longestGap: Number(longest.toFixed(1)), routeSeconds: Number(route.seconds.toFixed(1)), stops: route.ids.length };
    });

    await step('a spot named where the bot stands is a place it can recall by name', () => {
        assert.match(getCommand('!namePlace', agent).perform(agent, 'west end'), /west end/);
        assert.equal(memory().places.byName('west end').kind, 'named');
        assert.match(recall('west end'), /^PLACE\n- "west end"/);
    });

    await step('after a minute unable to see, it notices a new hut and a missing chest, and says so once', async () => {
        await walkTo(0, 70, 0);
        await toMiddle();
        await settled();
        // Boxed in, the bot sees nothing of the platform while the console changes it and waits out the
        // minute. Then the box is taken down in front of it: that it watched, and it is no news.
        await box('stone');
        await delay(800);
        await fill([8, 70, -8], [12, 72, -4], 'oak_planks');
        await fill([9, 70, -7], [11, 71, -5], 'air');
        for (const cell of CHEST) await set(cell, 'air');
        await stage.clearEntities(); // what the chest held, where a server drops it
        await delay(61_000);
        await box('air');
        await delay(1500);
        await settled();
        await delay(2500); // the two quiet seconds before a group of differences becomes a note
        await settled();
        const result = await act('test:noop', async () => true);
        const text = result.text ?? result.message ?? '';
        assert.match(text, /Noticed .*Gone: chest 1\./, text);
        assert.match(text, /Noticed .*New: oak_planks \d+\./, text);
        assert.doesNotMatch(text, /stone/, `it watched its box of stone open: ${text}`);
        // The hut stands partly on the chest's site, so its planks may be told in two notes.
        const planks = [...text.matchAll(/New: [^\n]*oak_planks (\d+)/g)].reduce((sum, found) => sum + Number(found[1]), 0);
        assert.ok(planks >= 20, `the walls it can see are counted, not only the ground row: ${text}`);
        assert.equal(memory().things.count('chest'), 0);
        const again = await act('test:noop', async () => true);
        assert.doesNotMatch(again.text ?? again.message ?? '', /Noticed/, 'a note is passed on once');
        assert.match(recall('changes'), /^CHANGES YOU NOTICED/);
        return { notes: text.split('\n').filter(line => line.startsWith('Noticed')) };
    });

    await step('memory is saved, in small files', async () => {
        assert.equal(memory().save(), 0);
        const dir = memory().dir;
        const files = readdirSync(dir);
        for (const name of ['trail.json', 'things.json', 'places.json', 'cells']) assert.ok(files.includes(name), `${name} is missing`);
        const regions = readdirSync(path.join(dir, 'cells')).filter(name => name.endsWith('.bin'));
        const bytes = regions.reduce((sum, name) => sum + statSync(path.join(dir, 'cells', name)).size, 0);
        return { regionFiles: regions.length, cellBytes: bytes, trailBytes: statSync(path.join(dir, 'trail.json')).size };
    });

    console.log(JSON.stringify({ status: 'passed', fairPlay: FAIR_PLAY, steps: results.length }));
} catch (error) {
    console.error(error);
    console.log(JSON.stringify({ status: 'failed', error: error.message, passedSteps: results.length }));
    process.exitCode = 1;
} finally {
    bot?.quit();
    await stage.stop();
    process.exit(process.exitCode ?? 0);
}
