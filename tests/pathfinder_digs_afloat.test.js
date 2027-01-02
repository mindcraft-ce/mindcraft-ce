// A route that digs from the water. The bot treads water while it digs, with its head out where it can reach the block from
// there. Under a roof, it sinks to the bottom where it can dig from there, five times as fast as afloat, and keeps its depth
// where it can't. In water it can stand in with its head out, it stands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

const SURFACE = 73; // the first cell over the water
const DIG_TICKS = 75;

// A pool in the dirt with a bank three blocks high, with or without a roof of ice on the water, or full of `plant`.
const pool = ({ bottom, roof, plant }) => (x, y, z) => {
    if (x < 0 || x > 4 || z < 0 || z > 4 || y < bottom) return y < SURFACE + 3 ? 'dirt' : 'air';
    if (y < SURFACE) return plant && y < SURFACE - 1 ? plant : 'water';
    return roof && y === SURFACE ? 'ice' : 'air';
};

function swimmer(t, blocks, y) {
    const bot = pathfinderBot({ blocks, position: new Vec3(0.5, y, 2.5) });
    t.after(() => bot.end());
    bot.entity.onGround = false;
    bot.entity.isInWater = true;
    return bot;
}

const underWater = (bot, height) => bot.blockAt(bot.entity.position.offset(0, height, 0)).name !== 'air';

// Walks to the goal. Each dig takes DIG_TICKS, and what the bot did while it dug from the water is told: how far it sank,
// how many ticks its eyes were under water, and whether it stood at the end.
async function digs(bot, goal) {
    bot.pathfinder.setGoal(goal);
    const seen = [];
    for (let tick = 0; tick < 1500 && bot.pathfinder.goal; tick++) {
        const dig = bot.pending('dig');
        if (!dig || !bot.entity.isInWater) { dig?.finish(); await bot.tick(); continue; }
        const from = bot.entity.position.y;
        const afloat = { sank: 0, eyesWet: 0 };
        for (let i = 0; i < DIG_TICKS && !dig.settled; i++) {
            await bot.tick();
            afloat.sank = Math.max(afloat.sank, from - bot.entity.position.y);
            if (underWater(bot, bot.entity.eyeHeight)) afloat.eyesWet++;
        }
        afloat.stands = bot.entity.onGround;
        seen.push(afloat);
        dig.finish(dig.block.name === 'ice' ? 'water' : 'air');
    }
    return seen;
}

for (const plant of [null, 'kelp_plant']) {
    test(`a bot digs into a bank over deep water${plant ? ' full of kelp' : ''} with its head out`, async t => {
        const bot = swimmer(t, pool({ bottom: 63, plant }), 71.4);
        const seen = await digs(bot, new pf.goals.GoalBlock(-3, SURFACE, 2));
        assert.ok(seen.length > 0, 'it dug from the water');
        for (const { sank, eyesWet } of seen) {
            assert.ok(sank < 1, `it sank ${sank.toFixed(1)} blocks`);
            assert.ok(eyesWet < 10, `its eyes were under water for ${eyesWet} ticks`);
        }
        assert.equal(bot.entity.position.floored().toString(), new Vec3(-3, SURFACE, 2).toString(), 'it is where it was sent');
        assert.equal(bot.controlState.jump, false);
    });
}

test('a bot that floats up in water one block deep stands in it to dig', async t => {
    const bot = swimmer(t, pool({ bottom: SURFACE - 1 }), SURFACE - 0.6);
    const seen = await digs(bot, new pf.goals.GoalBlock(-3, SURFACE, 2));
    assert.ok(seen.length > 0, 'it dug from the water');
    for (const { stands, eyesWet } of seen) assert.deepEqual({ stands, eyesWet }, { stands: true, eyesWet: 0 });
});

test('a bot under a roof over deep water keeps its depth while it digs up through it', async t => {
    const bot = swimmer(t, pool({ bottom: 63, roof: true }), 71.1);
    const [first] = await digs(bot, new pf.goals.GoalBlock(0, SURFACE, 2));
    assert.ok(first.sank < 1, `it sank ${first.sank.toFixed(1)} blocks`);
});

test('a bot under a roof digs it standing where the bottom is near enough', async t => {
    const bot = swimmer(t, pool({ bottom: 70, roof: true }), 71.1);
    const [first] = await digs(bot, new pf.goals.GoalBlock(0, SURFACE, 2));
    assert.equal(first.stands, true);
});

test('a bot keeps its depth where it digs out of reach of both the surface and the bottom', async t => {
    const bot = swimmer(t, pool({ bottom: 61 }), 67.5);
    const [first] = await digs(bot, new pf.goals.GoalBlock(-3, 67, 2));
    assert.ok(first.sank < 1, `it sank ${first.sank.toFixed(1)} blocks`);
});

test('a dig given up afloat leaves no key held', async t => {
    const bot = swimmer(t, pool({ bottom: 63 }), 71.4);
    bot.pathfinder.setGoal(new pf.goals.GoalBlock(-3, SURFACE, 2));
    for (let tick = 0; tick < 200 && !(bot.pending('dig') && bot.controlState.jump); tick++) await bot.tick();
    assert.equal(bot.controlState.jump, true, 'it treads water');
    bot.pathfinder.setGoal(null);
    await bot.tick(2);
    assert.ok(Object.values(bot.controlState).every(held => !held));
});
