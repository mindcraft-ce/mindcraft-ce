// goToGoal looks for a route in up to four searches, each moving its own way (breaking nothing, leaving no
// trace on farmland, digging a little, digging freely), and then walks the way of the first that found one.
// Each search and the walk get Movements of their own, so a setting made for one search, like the scout's
// free landings on farmland, never reaches the walk. A stop during any search ends the action before it walks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureWorld } from './helpers/fixture_world.js';
import { diggingBot, loadGameData } from './helpers/digging_bot.js';
import Vec3 from 'vec3';
import { goToGoal, goToPosition } from '../src/agent/library/skills.js';

// A bot on open ground whose searches answer with `answers`, one per search, in order. It records the
// Movements it was told to walk with, and whether it set off.
function searchingBot(answers) {
    loadGameData();
    const world = fixtureWorld({ min: [-4, -4, -4], max: [8, 8, 4] });
    world.fill('stone', [-4, -1, -4], [8, -1, 4]);
    let walked = false;
    const bot = diggingBot(world, {
        onSearch: (b) => {
            const answer = answers[b.pathfinder.searches.length - 1] ?? { status: 'noPath', path: [] };
            return typeof answer === 'function' ? answer(b) : answer;
        },
        onGoto: () => { walked = true; return Promise.resolve(); },
    });
    const setMovements = bot.pathfinder.setMovements;
    bot.pathfinder.walkMovements = null;
    bot.pathfinder.setMovements = (movements) => { bot.pathfinder.walkMovements = movements; setMovements(movements); };
    return { bot, walked: () => walked };
}

const goal = { x: 6, y: 0, z: 0, heuristic: () => 0 };
const step = (x, extra = {}) => ({ x, y: 0, z: 0, toBreak: [], toPlace: [], ...extra });

test('a stop during the search for a way round farmland ends the action before it walks', async () => {
    const { bot, walked } = searchingBot([
        // the scout finds a way, landing on farmland on the way
        { status: 'success', path: [step(1), step(2, { trampling: true })] },
        // and the search for a way round is stopped part way
        (b) => { b.interrupt_code = true; return { status: 'partial', path: [] }; },
    ]);
    assert.equal(await goToGoal(bot, goal), false);
    assert.equal(bot.pathfinder.searches.length, 2);
    assert.equal(walked(), false, 'it did not set off');
    assert.equal(bot.pathfinder.walkMovements, null, 'no walk was set up');
});

test('the walk on the scout\'s way still prices landings on farmland', async () => {
    // The scout found a way over farmland, and there is no way round that leaves no trace: the walk goes the
    // scout's way, breaking nothing, but its own search still prefers a level way round the crop.
    const { bot, walked } = searchingBot([
        { status: 'success', path: [step(1), step(2, { trampling: true })] },
        { status: 'noPath', path: [] },
    ]);
    assert.equal(await goToGoal(bot, goal), true);
    assert.ok(walked());
    const scout = bot.pathfinder.searches[0].movements;
    const walk = bot.pathfinder.walkMovements;
    assert.equal(scout.trampleCost, 0, 'the scout only marks its landings');
    assert.notEqual(walk, scout, 'the walk has Movements of its own');
    assert.equal(walk.canDig, false, 'and breaks nothing, as the scout\'s way does');
    assert.ok(walk.trampleCost > 0, `landings on farmland cost the walk something (${walk.trampleCost})`);
});

test('a search\'s settings stay with that search', async () => {
    // No way that breaks nothing, a way that leaves no trace isn't looked for, and the walk digs freely.
    const { bot } = searchingBot([
        { status: 'noPath', path: [] },
        { status: 'noPath', path: [] },
        { status: 'success', path: [step(1)] },
    ]);
    assert.equal(await goToGoal(bot, goal), true);
    const movements = bot.pathfinder.searches.map(s => s.movements);
    assert.equal(new Set([...movements, bot.pathfinder.walkMovements]).size, movements.length + 1, 'no two share an object');
    const walk = bot.pathfinder.walkMovements;
    assert.equal(walk.canDig, true);
    assert.equal(walk.digCost, 1, 'the cautious search\'s dig price is its own');
    assert.ok(walk.scafoldingBlocks.length > 0, 'the walk may build');
    // every one of them prices what the bot can't harvest the same way
    for (const m of [...movements, walk]) assert.equal(m.exclusionAreasBreak.length, 1);
});

test('the quick look for a way down to a deep goal leaves out what the walk would', async () => {
    // goToPosition first asks briefly whether any way reaches a goal far below, and digs down when none does.
    // That search must not plan through stone the bot has no pickaxe for, which the walk itself never digs.
    loadGameData();
    const world = fixtureWorld({ min: [-4, -6, -4], max: [8, 30, 4] });
    world.fill('stone', [-4, -6, -4], [8, 20, 4]);
    const bot = diggingBot(world, { position: [0.5, 21, 0.5] });
    await goToPosition(bot, 2, 0, 0, 1);
    const probe = bot.pathfinder.searches[0].movements;
    const stone = bot.blockAt(new Vec3(1, 20, 0));
    assert.equal(probe.exclusionBreak(stone), 100, 'stone by hand is priced out');
    assert.equal(probe.safeToBreak(stone), false);
});
