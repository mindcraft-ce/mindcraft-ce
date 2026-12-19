// Before a walk, goToGoal gets the bot out of whatever holds it in place. Powder snow is one: a bot that sinks
// into it can't walk out, and freezes while it stays. Like cobweb it has no collision box, so the check that
// looks for a block's shape around the bot's eyes and shins never finds it; it has to be named.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureWorld } from './helpers/fixture_world.js';
import { diggingBot, loadGameData } from './helpers/digging_bot.js';
import { goToGoal } from '../src/agent/library/skills.js';

// A bot whose route search is stopped as soon as it starts, so only what happens before it shows.
function stuckBot(world, position) {
    return diggingBot(world, {
        position,
        onSearch: bot => { bot.interrupt_code = true; return { status: 'partial', path: [] }; },
    });
}

test('a bot sunk in powder snow digs itself out before it walks', async () => {
    loadGameData();
    const world = fixtureWorld({ min: [-4, -4, -4], max: [4, 6, 4] });
    world.fill('stone', [-4, -1, -4], [4, -1, 4]);
    world.set('powder_snow', 0, 0, 0).set('powder_snow', 0, 1, 0);
    const bot = stuckBot(world, [0.5, 0.4, 0.5]);
    bot.entity.position.y = 0.4; // sunk part way, as powder snow lets a body sink slowly
    await goToGoal(bot, { x: 5, y: 0, z: 0 });
    assert.deepEqual(bot.dug.filter(cell => cell.startsWith('powder_snow')).sort(), ['powder_snow@0,0,0', 'powder_snow@0,1,0']);
});

test('powder snow beside the bot is left alone', async () => {
    loadGameData();
    const world = fixtureWorld({ min: [-4, -4, -4], max: [4, 6, 4] });
    world.fill('stone', [-4, -1, -4], [4, -1, 4]);
    world.set('powder_snow', 1, 0, 0).set('powder_snow', 1, 1, 0);
    const bot = stuckBot(world, [0.5, 0, 0.5]);
    await goToGoal(bot, { x: 5, y: 0, z: 0 });
    assert.deepEqual(bot.dug, []);
});
