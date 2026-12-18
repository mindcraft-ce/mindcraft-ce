// When a bot under sand or gravel finds no way up, goToGoal lets a column of it beside the bot run out: it digs
// the column's lowest block, what rests on it comes down, and it digs that, until nothing more comes. Only the
// sand and gravel is to go, and whatever held it up. Whatever is over the column (stone, someone's floor, a
// chest) stays, and a block the bot can't dig, or isn't let dig, ends the drain rather than being tried again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureWorld } from './helpers/fixture_world.js';
import { diggingBot, loadGameData } from './helpers/digging_bot.js';
import { goToGoal } from '../src/agent/library/skills.js';

// Stone floor everywhere, the bot at the origin, and the column at x 1 built from the given blocks upward.
function underSand(column, options = {}) {
    loadGameData();
    const world = fixtureWorld({ min: [-4, -4, -4], max: [4, 8, 4] });
    world.fill('stone', [-4, -1, -4], [4, -1, 4]);
    column.forEach((name, y) => world.set(name, 1, y, 0));
    return { world, bot: diggingBot(world, { position: [0.5, 0, 0.5], ...options }) };
}

// The goal is high above, and every walk to it fails, so the drain is all that runs.
async function walkUp(bot) {
    await assert.rejects(goToGoal(bot, { x: 0, y: 6, z: 4, heuristic: () => 10 }));
}

test('a drain digs the sand and what held it up, and stops at the stone over it', async () => {
    const { world, bot } = underSand(['dirt', 'sand', 'stone', 'oak_planks'], { items: ['wooden_pickaxe'] });
    await walkUp(bot);
    assert.deepEqual(bot.dug, ['dirt@1,0,0', 'sand@1,0,0']);
    assert.equal(world.nameAt(1, 2, 0), 'stone');
    assert.equal(world.nameAt(1, 3, 0), 'oak_planks');
});

test('a drain does not start on a block the bot can\'t harvest', async () => {
    // No pickaxe: the stone holding up the sand would take long to break and drop nothing.
    const { bot } = underSand(['stone', 'sand', 'sand']);
    await walkUp(bot);
    assert.deepEqual(bot.dug, []);
});

test('a dig that is refused ends the drain', async () => {
    const { bot } = underSand(['sand', 'sand', 'sand']);
    let tries = 0;
    bot.dig = () => {
        tries++;
        return Promise.reject(new Error('Digging aborted'));
    };
    await walkUp(bot);
    // goToGoal may try a drain more than once, but no drain asks again for a block it was refused
    assert.ok(tries <= 4, `tried ${tries} times`);
});
