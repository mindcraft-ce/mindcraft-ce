// goToSurface finds the ground level in the columns around the bot and goes there. It reads the world through
// the world queries, so under fair play an underground bot doesn't know how high the surface is: it climbs to
// the highest place it knows of and looks again from there. The top of water over the bot is a surface too, and from
// there the bot goes ashore where it sees a shore. And the Nether has no sky: its surface is the open ground under the
// bedrock roof, never the roof's top.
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
import { goToSurface, swimToShore } from '../src/agent/library/skills.js';

// A bot whose every walk ends where it was sent, nowhere when `arrives` is false, or `rises` blocks higher in its own
// column when that is still under the goal. It records where it was sent.
function walkingBot(world, position, { arrives = true, rises = Infinity, game = {} } = {}) {
    const goals = [];
    const bot = diggingBot(world, {
        position,
        onGoto: (b, goal) => {
            goals.push(new Vec3(goal.x, goal.y, goal.z));
            if (!arrives) return Promise.reject(Object.assign(new Error('No path to the goal!'), { name: 'NoPath' }));
            const from = b.entity.position;
            b.entity.position = from.y + rises < goal.y ? from.offset(0, rises, 0) : new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
            return Promise.resolve();
        },
    });
    Object.assign(bot.game, game);
    return { bot, goals };
}

function underFairPlay(t, bot, world) {
    const policy = resolvePolicy({ fair_play: 'strict' });
    const perception = createPerception({ bot, rules: policy, getStateId: (x, y, z) => world.getStateId(x, y, z), ...NO_BUDGETS });
    registerFairPlay(bot, { perception, policy });
    answer(bot, WORLD_QUERIES, fairQueries);
    t.after(() => { answer(bot, WORLD_QUERIES, null); unregisterFairPlay(bot); });
}

test('on the seabed, the surface is the top of the water', async () => {
    loadGameData();
    // water wider than the columns the bot looks at, so no column has dry ground on top
    const world = fixtureWorld({ min: [-8, -2, -8], max: [8, 16, 8] });
    world.fill('stone', [-8, -1, -8], [8, -1, 8]);
    world.fill('water', [-8, 0, -8], [8, 10, 8]);
    const { bot, goals } = walkingBot(world, [0.5, 0, 0.5]);
    assert.equal(await goToSurface(bot), true, bot.output);
    assert.equal(goals[0].y, 10, 'it swam up to the top water block');
    assert.match(bot.output, /Reached the surface at y=10: afloat, no shore in view\.\n$/);
});

test('a bot on a path or a slab, lower than a block, is on the surface', async () => {
    loadGameData();
    for (const [name, height] of [['dirt_path', 0.9375], ['stone_slab', 0.5]]) {
        const world = fixtureWorld({ min: [-8, -2, -8], max: [8, 16, 8] });
        world.fill('grass_block', [-8, -1, -8], [8, 0, 8]).fill(name, [0, 0, -8], [0, 0, 8]);
        const { bot, goals } = walkingBot(world, [0.5, height, 0.5], { rises: 0 });
        assert.equal(await goToSurface(bot), true, `${name}: ${bot.output}`);
        assert.equal(bot.output, 'Already on the surface at y=1.\n');
        assert.deepEqual(goals, []);
    }
});

// A lake 40 blocks long and three deep, its water's top at y 10: a cliff on its west side, a beach at its east end.
function lake() {
    loadGameData();
    const world = fixtureWorld({ min: [-10, 6, -4], max: [34, 24, 4] });
    world.fill('stone', [-10, 7, -4], [34, 7, 4]);
    world.fill('water', [-10, 8, -4], [34, 10, 4]);
    world.fill('stone', [-10, 8, -4], [-6, 20, 4]);
    world.fill('sand', [14, 8, -4], [34, 10, 4]);
    return world;
}

test('at the top of the water, the bot goes on to the nearest shore it can stand on', async () => {
    const { bot, goals } = walkingBot(lake(), [0.5, 10, 0.5]);
    assert.equal(await goToSurface(bot), true, bot.output);
    assert.deepEqual({ ...goals.at(-1) }, { x: 14, y: 11, z: 0 }, 'on the beach, not on top of the cliff nearer by');
    assert.match(bot.output, /Already on the surface at y=10: out of the water, at \(14, 11, 0\)\.\n$/);
});

test('a shore it can\'t get to is said, and the bot is at the surface all the same', async () => {
    const { bot } = walkingBot(lake(), [0.5, 10, 0.5], { arrives: false });
    assert.equal(await goToSurface(bot), true, bot.output);
    assert.match(bot.output, /the surface at y=10: afloat, could not get to the shore at \(14, 11, 0\)\.\n$/);
});

test('the search for a shore far out on the water gives way to the rest of the game', async () => {
    loadGameData();
    const world = fixtureWorld({ min: [-50, 60, -50], max: [50, 70, 50] });
    world.fill('stone', [-50, 60, -50], [50, 60, 50]).fill('water', [-50, 61, -50], [50, 64, 50]);
    for (const bob of [0, 1]) {
        const { bot } = walkingBot(world, [0.5, 64 + bob, 0.5], { game: { minY: 60, height: 10 } });
        let reads = 0, since = 0, most = 0, searching = true;
        const { blockAt } = bot;
        bot.blockAt = at => { reads++; most = Math.max(most, ++since); return blockAt(at); };
        const game = () => { since = 0; if (searching) setImmediate(game); };
        game();
        assert.equal(await goToSurface(bot), true);
        searching = false;
        assert.match(bot.output, /afloat, no shore in view/);
        assert.ok(most <= 2000, `${most} blocks looked at in one go`);
        assert.ok(reads <= 20000, `${reads} blocks looked at`);
    }
});

test('however it bobs, a swimmer with its head out is at the surface', async () => {
    for (const [height, isInWater] of [[11.02, false], [9.78, true]]) {
        const { bot, goals } = walkingBot(lake(), [0.5, 10, 0.5], { rises: 0 });
        bot.entity.position = new Vec3(0.5, height, 0.5);
        bot.entity.isInWater = isInWater;
        assert.equal(await goToSurface(bot), true, bot.output);
        assert.match(bot.output, /Already on the surface at y=10: /);
        assert.deepEqual(goals.map(goal => goal.x), [14], 'straight to the beach');
    }
});

// A walled pool three deep in open ground, five by five, under a lid.
function liddedPool() {
    loadGameData();
    const world = fixtureWorld({ min: [-8, -2, -8], max: [10, 8, 10] });
    world.fill('stone', [-8, -1, -8], [10, -1, 10]);
    world.fill('stone', [-1, 0, -1], [5, 3, 5]);
    world.fill('water', [0, 0, 0], [4, 2, 4]);
    return world;
}

// What a swim to the shore comes to, and where the bot looked as it swam. Its first step takes it ashore.
async function swim(world, position) {
    const { bot } = walkingBot(world, position);
    const looks = [];
    bot.lookAt = at => { looks.push(at.floored()); return Promise.resolve(); };
    bot.setControlState = (key, down) => { if (key === 'forward' && down) Object.assign(bot.entity, { isInWater: false, onGround: true }); };
    return { out: await swimToShore(bot), looks };
}

test('no shore is swum at through a wall', async () => {
    const world = liddedPool();
    assert.deepEqual(await swim(world, [0.5, 0, 0.5]), { out: false, looks: [] }, 'under the lid there is no way out');

    // In a hole in the lid, it climbs out on the lid, not at the ground behind the pool's wall.
    world.set('air', 0, 3, 0);
    const climb = await swim(world, [0.5, 1, 0.5]);
    assert.equal(climb.out, true);
    assert.equal(climb.looks[0].y, 5, 'its eyes over the top of the lid');

    // With a bank in place of the wall and the lid, it swims for the bank.
    world.fill('air', [-1, 0, -1], [5, 3, 5]).fill('stone', [-1, 0, -1], [5, 1, 5]).fill('water', [0, 0, 0], [4, 1, 4]);
    assert.equal((await swim(world, [2.5, 1, 2.5])).out, true);
});

test('a swim that drifts in under the lid of a pool is given up, with air left to get out', async () => {
    const world = liddedPool();
    world.set('air', 0, 3, 0);
    const { bot } = walkingBot(world, [0.5, 1, 0.5]);
    bot.entity.isInWater = true;
    let presses = 0;
    bot.setControlState = (key, down) => {
        if (key !== 'forward' || !down || ++presses > 1) return;
        bot.entity.position = new Vec3(1.5, 1, 0.5);
    };
    const start = Date.now();
    assert.equal(await swimToShore(bot), false);
    assert.equal(presses, 1, 'it does not push on under the lid');
    assert.ok(Date.now() - start < 1000);
});

// A closed cave three blocks high, the ground's top 18 blocks over it.
function cave() {
    loadGameData();
    const world = fixtureWorld({ min: [-8, -4, -8], max: [8, 30, 8] });
    world.fill('stone', [-8, -1, -8], [8, 20, 8]);
    world.fill('air', [-1, 0, -1], [1, 2, 1]);
    return world;
}

test('in a closed cave, the bot climbs toward the top of what it can see, not the surface it can\'t', async t => {
    const world = cave();
    const { bot, goals } = walkingBot(world, [0.5, 0, 0.5], { arrives: false });
    underFairPlay(t, bot, world);
    await goToSurface(bot);
    assert.ok(goals.length > 0, 'it set off');
    assert.ok(goals[0].y <= 4, `toward the cave roof, the highest it knows of, not the surface (${goals[0].y})`);
});

test('with fair play off the same bot goes straight for the surface', async () => {
    const world = cave();
    const { bot, goals } = walkingBot(world, [0.5, 0, 0.5], { arrives: false });
    await goToSurface(bot);
    assert.equal(goals[0].y, 21);
});

test('the climb goes on from each place it reaches, until it is out', async t => {
    // Each walk reaches its goal through the rock, as a walk that digs up would, and opens the cells it passes.
    const world = cave();
    const { bot, goals } = walkingBot(world, [0.5, 0, 0.5]);
    const goto = bot.pathfinder.goto;
    bot.pathfinder.goto = async (goal) => {
        const from = bot.entity.position.floored();
        for (let y = from.y; y <= goal.y + 1; y++) world.set('air', from.x, y, from.z);
        world.set('air', goal.x, goal.y, goal.z).set('air', goal.x, goal.y + 1, goal.z);
        await goto(goal);
    };
    underFairPlay(t, bot, world);
    assert.equal(await goToSurface(bot), true, bot.output);
    // the ground level counts to within two blocks, as a shallow dip does
    assert.ok(bot.entity.position.y >= 19, `out at y=${bot.entity.position.y}`);
    assert.ok(goals.length > 1, `it looked again on the way up (${goals.length} walks)`);
});

test('a walk that ends higher but short of the surface is gone on with; one that gets no higher is not', async () => {
    loadGameData();
    const world = fixtureWorld({ min: [-8, -12, -8], max: [8, 30, 8] });
    world.fill('stone', [-8, -12, -8], [8, 20, 8]);
    world.fill('air', [0, -10, 0], [0, 20, 0]); // a shaft thirty deep, open to the sky
    const { bot } = walkingBot(world, [0.5, -10, 0.5], { rises: 4 });
    assert.equal(await goToSurface(bot), true, bot.output);
    assert.match(bot.output, /Reached the surface at y=21/);

    const stuck = walkingBot(world, [0.5, -10, 0.5], { rises: 0 });
    assert.equal(await goToSurface(stuck.bot), false);
    assert.match(stuck.bot.output, /Could not reach the surface/);

    world.fill('water', [-8, -12, -8], [8, 20, 8]);
    const held = walkingBot(world, [0.5, 4.6, 0.5], { rises: 0 });
    assert.equal(await goToSurface(held.bot), false);
    assert.ok(held.goals.length <= 4, `from half way up a block it swam ${held.goals.length} times`);
});

test('in the Nether the bot goes to the open ground under the roof, not over it', async () => {
    loadGameData();
    const world = fixtureWorld({ min: [-8, 90, -8], max: [8, 132, 8] });
    world.fill('netherrack', [-8, 90, -8], [8, 99, 8]);
    world.fill('netherrack', [-8, 115, -8], [8, 126, 8]);
    world.fill('bedrock', [-8, 127, -8], [8, 127, 8]);
    // the bot is in a pit three blocks deep in the floor
    world.fill('air', [0, 96, 0], [0, 99, 0]);
    const { bot, goals } = walkingBot(world, [0.5, 96, 0.5], { arrives: false, game: { dimension: 'the_nether', minY: 0, height: 256 } });
    await goToSurface(bot);
    assert.ok(goals.length > 0, bot.output);
    assert.equal(goals[0].y, 100, 'on the floor of the open space, not on the roof at 128');
});
