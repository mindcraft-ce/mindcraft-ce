// The pathfinder pillars up by jumping and placing a block under itself. It sends the placement and leaves the
// world as it is until the server answers. A block written into the bot's own world ahead of the answer is what
// mineflayer's placeBlock reads as the block that was there before, so the server's own stone looks like no
// change ("Server refused") and a real refusal, back to air, looks like a success.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

const flat = (x, y) => y <= 69 ? 'stone' : 'air';

async function firstPlacement(t) {
    const bot = pathfinderBot({ blocks: flat, position: new Vec3(0.5, 70, 0.5), items: [{ name: 'cobblestone', count: 16 }] });
    t.after(() => bot.end());
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(0, 72, 0));
    for (let tick = 0; tick < 100 && !bot.pending('place'); tick++) await bot.tick();
    const place = bot.pending('place');
    assert.ok(place, 'a tower block was asked for');
    return { bot, place, cell: place.block.position.plus(place.face) };
}

test('a tower block is not put into the world before the server places it', async t => {
    const { bot, cell } = await firstPlacement(t);
    assert.equal(bot.blockAt(cell).name, 'air');
});

test('a tower block the server refuses stays air, and the move is tried again or another way', async t => {
    const { bot, place, cell } = await firstPlacement(t);
    const resets = [];
    bot.on('path_reset', reason => resets.push(reason));
    place.fail();
    await bot.tick(2);
    assert.equal(bot.blockAt(cell).name, 'air');
    assert.ok(resets.includes('place_error'));
});

test('with each block placed when the server answers, the bot pillars up to its goal', async t => {
    const { bot, place } = await firstPlacement(t);
    place.finish();
    for (let tick = 0; tick < 200 && bot.pathfinder.goal; tick++) {
        await bot.tick();
        bot.pending('place')?.finish();
    }
    assert.equal(bot.pathfinder.goal, null, `the goal was reached: ${bot.entity.position}`);
    assert.equal(bot.blockAt(new Vec3(0, 71, 0)).name, 'cobblestone');
});
