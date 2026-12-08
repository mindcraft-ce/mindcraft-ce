// SPDX-License-Identifier: CC0-1.0
// Live smoke test for perception against a real server (no model calls, free to run).
//   node tests/live/perception_smoke.js [--port=55918]
// Needs a Minecraft Java 1.21.11 server jar: set MC_TEST_SERVER_JAR, and MC_TEST_JAVA when Java isn't
// where the fixture looks for it.
//
// The unit tests prove the geometry on hand-built worlds. This checks the parts only a real server can:
// reading block states from real chunk columns, entity data and sounds from real packets, and how long a
// perception pass takes. The throwaway server has anti-xray off, so the raw bot *can* see the buried
// ore and the sealed chest; the test passes only if perception hides them anyway.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import Vec3 from 'vec3';
import rootSettings from '../../settings.js';
import { setSettings } from '../../src/agent/settings.js';
import { vanillaFixture, delay } from './vanilla_fixture.js';

const port = Number(process.argv.find(a => a.startsWith('--port='))?.split('=')[1] || 55918);
const results = [];
const step = async (name, fn) => {
    const started = Date.now();
    const details = await fn();
    const result = { name, status: 'passed', durationMs: Date.now() - started, ...(details || {}) };
    results.push(result);
    console.log(JSON.stringify(result));
};

const server = await vanillaFixture(port);
let bot;
try {
    setSettings({ ...rootSettings, host: '127.0.0.1', port, minecraft_version: '1.21.11', auth: 'offline' });
    const { initBot } = await import('../../src/utils/mcdata.js');
    const { createPerception } = await import('../../src/agent/perception/perception.js');
    const { sightRules } = await import('../../src/agent/perception/rules.js');

    bot = initBot('Lookout');
    bot.on('error', error => console.error('Bot error:', error.message));
    await once(bot, 'spawn');
    const cmd = server.command;

    // The scene, built by the server console (the director), on a stone platform in the air.
    await cmd('fill -14 69 -14 14 69 14 stone');
    await cmd('fill -14 70 -14 14 82 14 air');
    await cmd('fill 4 70 -2 8 74 2 stone');          // a solid lump east of the bot...
    await cmd('setblock 6 72 0 diamond_ore');        // ...with a diamond buried inside
    await cmd('setblock -6 70 0 diamond_ore');       // a diamond in the open, west
    await cmd('fill -2 70 6 2 74 10 stone');         // a sealed room, south...
    await cmd('fill -1 71 7 1 73 9 air');
    await cmd('setblock 0 71 8 chest');              // ...with a chest inside
    await cmd('fill -3 70 -7 3 75 -7 stone');        // a wall, north...
    await cmd('summon cow 0 70 -10 {NoAI:1b}');      // ...with a cow behind it
    await cmd('summon cow -9 70 -4 {NoAI:1b}');      // a cow in the open
    await cmd('tp Lookout 0.5 70 0.5 0 0');
    await delay(2500);

    // The strict rules: a straight line from the eye, through a player's screen. The bot sees one side at a
    // time, so it turns to each thing a step asks about, as a player would.
    const perception = createPerception({ bot, rules: sightRules(), searchBudgetMs: Infinity });
    const face = (x, y, z) => bot.lookAt(new Vec3(x, y, z), true);
    const ore = bot.registry.blocksByName.diamond_ore.id;
    const chest = bot.registry.blocksByName.chest.id;

    await step('the raw bot can see everything (anti-xray is off here)', () => {
        const raw = bot.findBlocks({ matching: [ore, chest], maxDistance: 32, count: 10 });
        assert.equal(raw.length, 3, `raw found ${raw.length}`);
    });

    await step('buried diamond and sealed chest are hidden; the diamond in the open is known', async () => {
        await face(6.5, 72.5, 0.5);
        assert.equal(perception.blockAt(new Vec3(6, 72, 0)), null);
        await face(0.5, 71.5, 8.5);
        assert.equal(perception.blockAt(new Vec3(0, 71, 8)), null);
        await face(-5.5, 70.5, 0.5);
        assert.equal(perception.blockAt(new Vec3(-6, 70, 0))?.name, 'diamond_ore');
        const found = perception.findBlocks({ matching: [ore, chest], maxDistance: 32, count: 10 });
        assert.deepEqual(found.map(p => [p.x, p.y, p.z]), [[-6, 70, 0]]);
    });

    await step('the cow behind the wall is not perceived; the one in the open is', async () => {
        await face(-5, 71, -8); // north-west, with both cows on screen
        await delay(3500); // past the moment a mob that slipped out of view is still known
        const cows = perception.entities().filter(e => e.name === 'cow');
        assert.equal(cows.length, 1, `perceived ${cows.length} cows`);
        assert.ok(cows[0].position.x < -5);
    });

    await step('what is behind the bot is not seen until it turns', async () => {
        await face(5.5, 70.5, 0.5); // east: the diamond in the open is behind it now
        assert.equal(perception.blockAt(new Vec3(-6, 70, 0)), null);
        await face(-5.5, 70.5, 0.5);
        assert.equal(perception.blockAt(new Vec3(-6, 70, 0))?.name, 'diamond_ore');
    });

    await step('timing: a !nearbyBlocks-sized query', () => {
        const everything = bot.registry.blocksArray.filter(b => b.name !== 'air').map(b => b.id);
        const t = performance.now();
        const near = perception.findBlocks({ matching: everything, maxDistance: 8, count: 10000 });
        const nearbyMs = performance.now() - t;
        return { nearbyBlocksMs: Math.round(nearbyMs), nearbyKnown: near.length };
    });

    await step('the cow behind the wall is heard, by name and direction, though it is not seen', async () => {
        perception.start(); // listens to the server's sound packets
        await cmd('damage @e[type=cow,x=0,y=70,z=-10,distance=..3,limit=1] 1'); // it cries out
        await delay(1500);
        const heard = perception.heard();
        perception.stop();
        assert.ok(heard.some(h => h.subject === 'cow' && h.direction === 'north'), `heard ${JSON.stringify(heard)}`);
        assert.equal(perception.entities().filter(e => e.name === 'cow').length, 1, 'still only the cow in the open is seen');
        return { heard: heard.map(h => `${h.subject} (${h.text})`) };
    });

    await step('a door opening and a blast behind the wall are heard from the server\'s sound packets', async () => {
        perception.start();
        // The sounds a server plays when a player opens a door and when something blows up, sent as it
        // sends them to every player in earshot.
        await cmd('playsound minecraft:block.wooden_door.open block @a 0 71 -8');
        await cmd('playsound minecraft:entity.generic.explode block @a 0 71 -8');
        await delay(1500);
        const heard = perception.heard();
        perception.stop();
        assert.ok(heard.some(h => h.subject === 'door (opened)' && h.direction === 'north' && !h.seen), `heard ${JSON.stringify(heard)}`);
        assert.ok(heard.some(h => h.subject === 'explosion' && h.news), `heard ${JSON.stringify(heard)}`);
        return { heard: heard.map(h => `${h.subject} (${h.text})`) };
    });

    console.log(JSON.stringify({ status: 'passed', steps: results.length }));
} catch (error) {
    console.error(error);
    console.log(JSON.stringify({ status: 'failed', error: error.message, passedSteps: results.length }));
    process.exitCode = 1;
} finally {
    bot?.quit();
    await server.stop();
}
