// bot.pathfinder.stop() stops what the pathfinder is doing, and nothing else. With nothing to stop it does
// nothing: the keys may be held by a skill's own loop, and the bot may be moving for reasons of its own (a
// knockback, a jump). With a goal but no path yet it stops at once, since there is no node to wait for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

const flat = (x, y) => y <= 69 ? 'stone' : 'air';

test('stop() with nothing to stop leaves the keys, the speed and the place of the bot alone', t => {
    const bot = pathfinderBot({ blocks: flat, position: new Vec3(0.8, 70, 0.5) });
    t.after(() => bot.end());
    let stops = 0;
    bot.on('path_stop', () => { stops++; });
    // a skill walks the bot itself
    bot.setControlState('forward', true);
    bot.entity.velocity.x = 0.2;
    bot.pathfinder.stop();
    assert.equal(stops, 0, 'no path_stop');
    assert.equal(bot.getControlState('forward'), true);
    assert.equal(bot.entity.velocity.x, 0.2);
    assert.equal(bot.entity.position.x, 0.8, 'not moved to the middle of its block');
});

test('stop() with a goal and no path yet stops at once', async t => {
    const bot = pathfinderBot({ blocks: flat, position: new Vec3(0.5, 70, 0.5) });
    t.after(() => bot.end());
    const walk = bot.pathfinder.goto(new pf.goals.GoalBlock(8, 70, 0));
    bot.pathfinder.stop();
    await assert.rejects(walk, { name: 'PathStopped' });
    assert.equal(bot.pathfinder.goal, null);
    // and the stop is not left pending, to cancel the next goal
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(3, 70, 0));
    for (let tick = 0; tick < 100 && bot.pathfinder.goal; tick++) await bot.tick();
    assert.equal(bot.pathfinder.goal, null);
    assert.ok(bot.entity.position.distanceTo(new Vec3(3.5, 70, 0.5)) < 0.5, `walked to the next goal: ${bot.entity.position}`);
});

// A stop waits for the next node, and is forced after a second when the bot can't get there. What the forced
// stop ends is everything the path had under way, as any dropped path does: the dig, the placement, the walk
// back to the middle of the block. Left set, isBuilding() stays true with the pathfinder idle, and the agent
// won't put a weapon in the bot's hand in place of the block.
async function stopAfter(bot, started) {
    for (let tick = 0; tick < 200 && !started(); tick++) await bot.tick();
    assert.ok(started(), 'the work began');
    let stopped = false;
    bot.on('path_stop', () => { stopped = true; });
    bot.pathfinder.stop();
    for (let tick = 0; tick < 30 && !stopped; tick++) await bot.tick();
    assert.ok(stopped, 'the stop was forced within a second and a half');
    await bot.tick(2);
}

test('a stop forced mid-dig stops the dig', async t => {
    const wall = (x, y) => y <= 69 ? 'stone' : x === 2 && y <= 71 ? 'obsidian' : 'air';
    const bot = pathfinderBot({ blocks: wall, position: new Vec3(0.5, 70, 0.5) });
    t.after(() => bot.end());
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(4, 70, 0));
    await stopAfter(bot, () => bot.pending('dig'));
    assert.equal(bot.pending('dig'), undefined, 'the dig was called off');
    assert.equal(bot.pathfinder.isMining(), false);
    assert.equal(bot.pathfinder.goal, null);
});

test('a stop forced mid-placement leaves the bot not building', async t => {
    const bot = pathfinderBot({ blocks: flat, position: new Vec3(0.5, 70, 0.5), items: [{ name: 'dirt', count: 16 }] });
    t.after(() => bot.end());
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(0, 72, 0));
    await stopAfter(bot, () => bot.pathfinder.isBuilding());
    assert.equal(bot.pathfinder.isBuilding(), false);
    assert.equal(bot.pathfinder.goal, null);
    // a late answer to the placement changes nothing
    bot.pending('place')?.finish();
    await bot.tick(2);
    assert.equal(bot.pathfinder.isBuilding(), false);
    assert.equal(bot.pathfinder.isMoving(), false);
});
