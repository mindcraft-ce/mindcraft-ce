// The staircase goToPosition digs toward a goal far below, walked with the game's own physics: each step down is taken
// at the first try, over the edge the bot dug and onto the ground under it. The bot stands in the middle of rock, and its
// path searches find nothing, so only the staircase moves it. The clock is the game's: a tick of it is 50 ms. A slow
// computer runs some of them in a row (mineflayer makes up for at most four at once), with the bot's own code in between.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { goToPosition } from '../src/agent/library/skills.js';
import { loadGameData } from './helpers/digging_bot.js';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

const DIG_TICKS = 12; // stone with a stone pickaxe
const START = new Vec3(0, 84, 0);

/**
 * Digs down ten levels from START toward the east, through rock with the `hollow` cells open, and tells how it went.
 * `atOnce`: how many ticks of the game run in a row.
 */
async function digTenDown(t, hollow = () => false, atOnce = 1) {
    loadGameData();
    const start = (x, y, z) => x === START.x && z === START.z && (y === START.y || y === START.y + 1);
    const bot = pathfinderBot({
        blocks: (x, y, z) => (start(x, y, z) || hollow(x, y, z) ? 'air' : 'stone'),
        position: START.offset(0.5, 0, 0.5), items: [{ name: 'stone_pickaxe', count: 1 }],
    });
    t.after(() => bot.end());
    Object.assign(bot, { output: '', health: 20, interrupt_code: false, modes: { isOn: () => false }, tool: { equipForBlock: async () => {} } });
    bot.pathfinder.getPathFromTo = function* () { yield { result: { status: 'noPath', path: [] } }; };
    bot.pathfinder.goto = () => Promise.reject(Object.assign(new Error('No path to the goal!'), { name: 'NoPath' }));

    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
    let done = false, ticks = 0, dug = 0, stood = bot.entity.position.y, fell = 0;
    // the staircase ends three blocks over its goal
    const walk = goToPosition(bot, START.x + 12, START.y - 13, START.z, 1).finally(() => { done = true; });
    while (!done) {
        bot.interrupt_code = ticks > 20 * 300;
        await bot.tick();
        ticks++;
        fell = Math.max(fell, stood - bot.entity.position.y);
        if (bot.entity.onGround) stood = bot.entity.position.y;
        const dig = bot.pending('dig');
        if (dig && (dig.ticks = (dig.ticks ?? 0) + 1) >= DIG_TICKS) { dig.finish(); dug++; }
        if (ticks % atOnce) continue;
        t.mock.timers.tick(50 * atOnce);
        await new Promise(resolve => setImmediate(resolve));
    }
    await walk;
    const columns = new Set(bot.requests.map(({ block }) => `${block.position.x},${block.position.z}`));
    return { bot, dug, fell, columns, walking: (ticks - dug * DIG_TICKS) / 20, lower: START.y - bot.entity.position.y };
}

test('ten levels down in plain rock are a stair one block wide, each step taken at once', async t => {
    const { bot, dug, fell, columns, walking, lower } = await digTenDown(t);
    const told = `${dug} blocks dug in ${columns.size} columns, ${walking} s walking, fell ${fell}: ${bot.output}`;
    assert.equal(lower, 10, told);
    assert.equal(dug, 30, told);
    assert.equal(columns.size, 10, told);
    assert.ok(walking <= 10, told);
    assert.ok(fell <= 1, told);
});

test('a step down at the brink of a cave stays on its ground', async t => {
    // The stairs come out of the rock at x 4, onto a ledge one block wide: as high as the step, or two blocks under it.
    // From x 5 on the rock is hollow, far down.
    for (const ledge of [79, 77]) for (const atOnce of [1, 2, 3, 4]) {
        await t.test(`a ledge at y ${ledge}, ${atOnce} ticks in a row`, async t => {
            const { bot, fell, lower } = await digTenDown(t, (x, y) => y <= 83 && (x >= 5 ? y >= 62 : x === 4 && y > ledge), atOnce);
            const told = `fell ${fell}, now at ${bot.entity.position}: ${bot.output}`;
            assert.ok(fell <= 3, told);
            assert.equal(lower, 10, told);
        });
    }
});

test('a step down onto the floor of a low cave takes the drop, and the stairs go on', async t => {
    // A cave three high whose floor is two blocks under the step that opens it.
    const { bot, fell, lower } = await digTenDown(t, (x, y) => x >= 4 && y >= 77 && y <= 79);
    const told = `fell ${fell}, now at ${bot.entity.position}: ${bot.output}`;
    assert.ok(fell <= 3, told);
    assert.ok(lower >= 10, told);
});
