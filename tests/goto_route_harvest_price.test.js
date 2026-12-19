// goToGoal's route searches leave out blocks the bot would stop to dig: one its tools can't harvest, which is
// slow and drops nothing. Snow is the exception the walk itself makes: it breaks by hand in a moment, so a walk
// digs through it with no shovel, and the route has to be allowed to plan through it too, or a bot without a
// shovel goes the long way round every snowdrift. The rule is a price on the dig, through the pathfinder's
// break exclusions, rather than a veto: other prices on the same block add up with it, and can lower it.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { fixtureWorld } from './helpers/fixture_world.js';
import { diggingBot, loadGameData } from './helpers/digging_bot.js';
import { goToGoal } from '../src/agent/library/skills.js';
import { isSnow } from '../src/utils/mcdata.js';

// The Movements of every search goToGoal ran, for a bot holding `items`, with a block of each name in a row.
async function searchesFor(items, names) {
    loadGameData();
    const world = fixtureWorld({ min: [-4, -4, -4], max: [8, 8, 4] });
    world.fill('stone', [-4, -1, -4], [8, -1, 4]);
    names.forEach((name, i) => world.set(name, i + 1, 0, 0));
    const bot = diggingBot(world, { items });
    await assert.rejects(goToGoal(bot, { x: 8, y: 0, z: 0 }));
    const at = name => bot.blockAt(new Vec3(names.indexOf(name) + 1, 0, 0));
    return { searches: bot.pathfinder.searches.map(s => s.movements).filter(m => m.canDig), at };
}

test('a route may dig through snow with no shovel, and not through stone with no pickaxe', async () => {
    const { searches, at } = await searchesFor([], ['snow_block', 'stone', 'dirt']);
    assert.ok(searches.length >= 2, 'the searches that dig ran');
    for (const movements of searches) {
        assert.equal(movements.safeToBreak(at('snow_block')), true, 'snow by hand');
        assert.equal(movements.safeToBreak(at('dirt')), true, 'dirt by hand');
        assert.equal(movements.safeToBreak(at('stone')), false, 'stone by hand');
    }
});

test('with a pickaxe the stone is dug', async () => {
    const { searches, at } = await searchesFor(['wooden_pickaxe'], ['stone']);
    for (const movements of searches) assert.equal(movements.safeToBreak(at('stone')), true);
});

test('the price for a block the bot can\'t harvest can be lowered by another', async () => {
    // A caller that takes the slow, wasted dig on purpose adds its own exclusion with the opposite price.
    const { searches, at } = await searchesFor([], ['stone']);
    for (const movements of searches) {
        movements.exclusionAreasBreak.push(block => (block.name === 'stone' ? -100 : 0));
        assert.equal(movements.safeToBreak(at('stone')), true);
    }
});

test('snow is told by name, in each of its forms', () => {
    for (const name of ['snow', 'snow_block', 'powder_snow']) assert.equal(isSnow(name), true, name);
    for (const name of ['snowball', 'stone', 'ice', 'packed_ice', null, undefined]) assert.equal(isSnow(name), false, String(name));
});
