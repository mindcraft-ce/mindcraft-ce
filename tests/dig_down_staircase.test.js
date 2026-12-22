// When no path reaches a goal far below, goToPosition digs down toward it: a staircase, one block over and one
// down at a time. Each cell is opened from the top down, so the bot sees each one before it opens the one under
// it, and it steps down only onto ground it has seen. That way it works under fair play, where the bot knows only
// what it touches and sees: a straight shaft drops onto ground two blocks down that it has never seen.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { fixtureWorld, NO_BUDGETS } from './helpers/fixture_world.js';
import { diggingBot, loadGameData } from './helpers/digging_bot.js';
import { WORLD_QUERIES } from '../src/agent/library/world_queries.js';
import { answer } from './helpers/slots.js';
import { fairQueries, registerFairPlay, unregisterFairPlay } from '../src/agent/fairplay/fair_queries.js';
import { resolvePolicy } from '../src/agent/fairplay/policy.js';
import { createPerception } from '../src/agent/perception/perception.js';
import { goToPosition } from '../src/agent/library/skills.js';

// Solid stone up to y 20, open air over it, and the bot standing on top.
function rock() {
    loadGameData();
    const world = fixtureWorld({ min: [-6, -6, -6], max: [14, 30, 6] });
    world.fill('stone', [-6, -6, -6], [14, 20, 6]);
    return world;
}

// A bot with a pickaxe, whose path searches find nothing, so only the dig down moves it. It records each cell its
// feet were in.
function minerAt(world, position = [0.5, 21, 0.5], items = ['diamond_pickaxe']) {
    const bot = diggingBot(world, { position, items });
    bot.visited = [];
    const setControlState = bot.setControlState;
    bot.setControlState = (control, on) => {
        setControlState(control, on);
        const feet = bot.entity.position.floored();
        if (!bot.visited.some(v => v.equals(feet))) bot.visited.push(feet);
    };
    return bot;
}

function underFairPlay(t, bot, world) {
    const policy = resolvePolicy({ fair_play: 'strict' });
    const perception = createPerception({ bot, rules: policy, getStateId: (x, y, z) => world.getStateId(x, y, z), ...NO_BUDGETS });
    registerFairPlay(bot, { perception, policy });
    answer(bot, WORLD_QUERIES, fairQueries);
    t.after(() => { answer(bot, WORLD_QUERIES, null); unregisterFairPlay(bot); });
}

test('under fair play the bot digs down toward a goal far below', async t => {
    const world = rock();
    const bot = minerAt(world);
    underFairPlay(t, bot, world);
    await goToPosition(bot, 6, 0, 0, 1);
    assert.ok(bot.entity.position.y <= 8, `got down to y=${bot.entity.position.y}: ${bot.output}`);
    assert.doesNotMatch(bot.output, /Dug down 0 blocks/);
});

test('with fair play off it digs the same way', async () => {
    const world = rock();
    const bot = minerAt(world);
    await goToPosition(bot, 6, 0, 0, 1);
    assert.ok(bot.entity.position.y <= 8, `got down to y=${bot.entity.position.y}: ${bot.output}`);
});

test('every step down lands on ground, never a drop', async t => {
    // A staircase: the feet go down one block a step, never more, so the bot never falls into a hole it dug
    const world = rock();
    const bot = minerAt(world);
    underFairPlay(t, bot, world);
    await goToPosition(bot, 6, 0, 0, 1);
    for (let i = 1; i < bot.visited.length; i++) {
        const drop = bot.visited[i - 1].y - bot.visited[i].y;
        assert.ok(drop <= 1, `fell ${drop} blocks from ${bot.visited[i - 1]} to ${bot.visited[i]}`);
    }
});

test('a cell opened onto water is not stepped into', async t => {
    // Water hidden in the rock, beside the way the stairs would go.
    const world = rock();
    // The stairs reach x 4 with the feet at y 17: that cell is opened beside the water.
    world.set('water', 4, 17, 1).set('water', 4, 16, 1).set('water', 4, 17, -1).set('water', 4, 16, -1);
    const bot = minerAt(world);
    underFairPlay(t, bot, world);
    await goToPosition(bot, 6, 0, 0, 1);
    assert.ok(bot.dug.includes('stone@4,17,0'), 'the cell beside the water was opened');
    const water = [new Vec3(4, 17, 1), new Vec3(4, 16, 1), new Vec3(4, 17, -1), new Vec3(4, 16, -1)];
    for (const feet of bot.visited) {
        for (const cell of [feet, feet.offset(0, 1, 0)]) {
            assert.ok(!water.some(w => w.manhattanDistanceTo(cell) <= 1), `stood at ${feet}, beside the water`);
        }
    }
    assert.ok(bot.entity.position.y <= 8, `it found another way down (y=${bot.entity.position.y})`);
});

// Lava hidden in the rock beside the way the stairs would go, which the bot finds only by opening a cell.
function hiddenLava() {
    const world = rock();
    // the stairs reach x 4 with the feet at y 17: that cell is opened beside the lava
    for (const z of [1, -1]) world.set('lava', 4, 17, z).set('lava', 4, 16, z);
    return world;
}
const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
// The cells against the lava that are open now: where it would flow.
function openToLava(world) {
    const open = [];
    for (const [x, y, z] of [...world.cells()]) {
        if (world.nameAt(x, y, z) !== 'lava') continue;
        for (const [dx, dy, dz] of SIDES) {
            const name = world.nameAt(x + dx, y + dy, z + dz);
            if (name === 'air') open.push(`${x + dx},${y + dy},${z + dz}`);
        }
    }
    return open;
}

test('a cell opened onto lava is closed again, and the stairs go on another way', async t => {
    const world = hiddenLava();
    const bot = minerAt(world, undefined, ['diamond_pickaxe', 'cobblestone']);
    underFairPlay(t, bot, world);
    await goToPosition(bot, 6, 0, 0, 1);
    assert.ok(bot.placed.length > 0, 'it put a block back');
    assert.deepEqual(openToLava(world), [], 'no opening is left toward the lava');
    assert.ok(bot.entity.position.y <= 8, `it went on down (y=${bot.entity.position.y}): ${bot.output}`);
});

test('with nothing to close it off, the bot stops digging where it uncovered lava', async t => {
    const world = hiddenLava();
    const bot = minerAt(world);
    underFairPlay(t, bot, world);
    await goToPosition(bot, 6, 0, 0, 1);
    assert.match(bot.output, /lava/);
    assert.ok(bot.entity.position.y >= 17, `it dug no further down (y=${bot.entity.position.y})`);
});

test('with fair play off, lava it can see is never opened onto', async () => {
    const world = rock();
    world.fill('lava', [2, 14, -1], [4, 16, 1]);
    const bot = minerAt(world);
    await goToPosition(bot, 6, 0, 0, 1);
    const lava = (x, y, z) => world.nameAt(x, y, z) === 'lava';
    for (const cell of bot.dug.map(d => d.split('@')[1].split(',').map(Number))) {
        const [x, y, z] = cell;
        const touching = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([dx, dy, dz]) => lava(x + dx, y + dy, z + dz));
        assert.ok(!touching, `dug ${cell}, against the lava`);
    }
});

test('a bot that is not standing on anything gives up waiting for ground', async () => {
    // On a ladder, vines or scaffolding the bot is not on the ground, and stays that way.
    const world = rock();
    const bot = minerAt(world);
    Object.defineProperty(bot.entity, 'onGround', { get: () => false, set: () => {}, configurable: true });
    let finished = false;
    const walk = goToPosition(bot, 6, 0, 0, 1).then(() => { finished = true; });
    const deadline = Date.now() + 10000;
    while (!finished && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
    const byItself = finished;
    bot.interrupt_code = true; // ends the walk if it is still waiting
    await walk;
    assert.ok(byItself, 'the dig down stopped waiting by itself');
});
