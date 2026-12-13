// Live smoke test for perception against a real server (no model calls, free to run).
//   node tests/live/perception_smoke.js [--port=55918] [--only=<part of a step's name>]
// Needs a Minecraft Java server jar: set MC_TEST_SERVER_JAR, MC_TEST_VERSION when it isn't 1.21.11, and
// MC_TEST_JAVA when Java isn't where the fixture looks for it. It runs on the stage (stage.js).
//
// The unit tests prove the geometry on hand-built worlds. This checks the parts only a real server can:
// reading block states from the chunks a server sends, entities and sounds from real packets, and how long a
// perception pass takes. The server sends the bot every block it has loaded, buried or not (anti-xray is off),
// so the raw bot can see the buried ore and the sealed chest; the test passes only if perception hides them
// anyway.
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import rootSettings from '../../settings.js';
import { setSettings } from '../../src/agent/settings.js';
import { openStage, delay, waitFor } from './stage.js';

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1];
const port = Number(arg('port') || 55918);
const ONLY = arg('only');
const NAME = 'Lookout';
const results = [];
const step = async (name, fn) => {
    if (ONLY && !name.includes(ONLY)) return;
    const started = Date.now();
    const details = await fn();
    const result = { name, status: 'passed', durationMs: Date.now() - started, ...(details || {}) };
    results.push(result);
    console.log(JSON.stringify(result));
};

// The scene stands on a stone platform in the air, with the bot in the middle of it at 0, 70, 0.
const BURIED = [6, 72, 0];       // east: a diamond inside a lump of stone
const IN_VIEW = [-6, 70, 0];     // west: a diamond in the open
const CHEST = [0, 71, 8];        // south: a chest in a sealed room
const HIDDEN_COW = [0, 71, -10]; // north: a cow in a sealed stone pen
const SEEN_COW = [-9, 71, -4];   // west: a cow in a glass pen, in plain view
const DOOR = [3, 71, -12];       // north, past the pen: a door sealed in stone, opened by a block set over it
const BLAST = [-6, 71, 9];       // south-west: a sealed stone cell for a creeper to go off in

const stage = await openStage({ port });
let bot;
try {
    setSettings({ ...rootSettings, ...stage.settings });
    const { initBot } = await import('../../src/utils/mcdata.js');
    const { createPerception } = await import('../../src/agent/perception/perception.js');
    const { sightRules } = await import('../../src/agent/perception/rules.js');

    bot = initBot(NAME);
    bot.on('error', error => console.error('Bot error:', error.message));
    await stage.join(bot);
    const cmd = stage.cmd;
    await stage.noSpawning();
    await stage.freezeDay();

    // The scene, built by the server console (the director).
    await cmd('fill -14 66 -14 14 68 14 dirt');      // three layers of dirt under the platform...
    await cmd('fill -14 69 -14 14 69 14 stone');     // ...covered by it, as a flat world's floor covers its dirt
    await cmd('fill -14 70 -14 14 82 14 air');
    await cmd('fill 4 70 -2 8 74 2 stone');          // a solid lump east of the bot...
    await cmd(`setblock ${BURIED.join(' ')} diamond_ore`);   // ...with a diamond buried inside
    await cmd(`setblock ${IN_VIEW.join(' ')} diamond_ore`);  // a diamond in the open, west
    await cmd('fill -2 70 6 2 74 10 stone');         // a sealed room, south...
    await cmd('fill -1 71 7 1 73 9 air');
    await cmd(`setblock ${CHEST.join(' ')} chest`);  // ...with a chest inside
    await cmd('fill -1 70 -11 1 73 -9 stone');       // a sealed pen north, for a cow nobody can see...
    await cmd('fill 0 71 -10 0 72 -10 air');
    await cmd('fill -10 70 -5 -8 73 -3 glass');      // ...and a glass one west, for a cow in plain view
    await cmd('fill -9 71 -4 -9 72 -4 air');
    await cmd('fill 2 70 -13 4 73 -11 stone');       // a door sealed in stone, north
    await stage.door(...DOOR);
    await cmd('fill -7 70 8 -5 73 10 stone');        // and a sealed cell south-west
    await cmd(`fill ${BLAST.join(' ')} ${BLAST[0]} ${BLAST[1] + 1} ${BLAST[2]} air`);
    // In the middle of its cell, so each cow fits its pen.
    for (const [x, y, z] of [HIDDEN_COW, SEEN_COW]) await cmd(`summon cow ${x + 0.5} ${y} ${z + 0.5}`);
    await cmd(`tp ${NAME} 0.5 70 0.5 0 0`);
    await delay(2500);
    stage.fillsFit();
    assert.equal(bot.blockAt(new Vec3(0, 69, 0))?.name, 'stone', 'the bot stands on the platform');

    // A player's own eyes: a straight line from the eye, through a player's screen. The bot sees one side at a
    // time, so it turns to each thing a step asks about, as a player would.
    const perception = createPerception({ bot, rules: sightRules(), searchBudgetMs: Infinity });
    const face = (x, y, z) => bot.lookAt(new Vec3(x + 0.5, y + 0.5, z + 0.5), true);
    const id = name => bot.registry.blocksByName[name].id;
    const cows = list => list.filter(e => e.name === 'cow');

    await step('the raw bot is sent everything: both diamonds, the chest and the dirt', () => {
        const raw = bot.findBlocks({ matching: [id('diamond_ore'), id('chest')], maxDistance: 32, count: 10 });
        assert.equal(raw.length, 3, `raw found ${raw.length}`);
        assert.equal(bot.blockAt(new Vec3(0, 68, 0))?.name, 'dirt');
    });

    await step('the buried diamond and the sealed chest are hidden; the diamond in the open is known', async () => {
        await face(...BURIED);
        assert.equal(perception.blockAt(new Vec3(...BURIED)), null);
        await face(...CHEST);
        assert.equal(perception.blockAt(new Vec3(...CHEST)), null);
        await face(...IN_VIEW);
        assert.equal(perception.blockAt(new Vec3(...IN_VIEW))?.name, 'diamond_ore');
        const found = perception.findBlocks({ matching: [id('diamond_ore'), id('chest')], maxDistance: 32, count: 10 });
        assert.deepEqual(found.map(p => [p.x, p.y, p.z]), [IN_VIEW]);
    });

    await step('the floor is known and the dirt under it is not', async () => {
        await face(3, 69, 3);
        assert.equal(perception.blockAt(new Vec3(3, 69, 3))?.name, 'stone');
        assert.equal(perception.blockAt(new Vec3(3, 68, 3)), null);
        assert.equal(perception.findBlocks({ matching: id('dirt'), maxDistance: 16, count: 100 }).length, 0);
        assert.ok(perception.findBlocks({ matching: id('stone'), maxDistance: 8, count: 1000 }).length > 50);
    });

    await step('the cow in the sealed pen is not perceived; the one behind glass is', async () => {
        await face(-5, 71, -8); // north-west, with both pens on screen
        const raw = cows(Object.values(bot.entities)).filter(e => e.position.distanceTo(bot.entity.position) < 20);
        assert.equal(raw.length, 2, `the server sent ${raw.length} cows nearby`);
        const seen = cows(perception.entities());
        assert.equal(seen.length, 1, `perceived ${seen.length} cows`);
        assert.ok(seen[0].position.x < -5, 'the one perceived is the one behind glass');
    });

    await step('what is behind the bot is not seen until it turns', async () => {
        await face(5, 70, 0); // east: the diamond in the open is behind it now
        assert.equal(perception.blockAt(new Vec3(...IN_VIEW)), null);
        await face(...IN_VIEW);
        assert.equal(perception.blockAt(new Vec3(...IN_VIEW))?.name, 'diamond_ore');
    });

    await step('timing: a !nearbyBlocks-sized query', () => {
        const everything = bot.registry.blocksArray.filter(b => b.name !== 'air').map(b => b.id);
        const t = performance.now();
        const near = perception.findBlocks({ matching: everything, maxDistance: 8, count: 10000 });
        const nearbyMs = performance.now() - t;
        return { nearbyBlocksMs: Math.round(nearbyMs), nearbyKnown: near.length };
    });

    await step('a door opening and a blast, each sealed in stone, are heard and placed, though neither is seen', async () => {
        perception.start(); // listens for what the server sends about sounds
        try {
            // Powered from over its top half, the door swings open, with the sound a server sends everyone in
            // earshot of a door.
            await cmd(`setblock ${DOOR[0]} ${DOOR[1] + 2} ${DOOR[2]} redstone_block`);
            await waitFor(() => perception.heard().some(h => h.subject === 'door (opened)'), 5000,
                () => `no door heard: ${JSON.stringify(perception.heard())}`);
            await cmd('difficulty easy'); // a creeper is gone at once from a peaceful world
            await stage.blast(BLAST[0] + 0.5, BLAST[1], BLAST[2] + 0.5);
            await waitFor(() => perception.heard().some(h => h.subject === 'explosion'), 8000,
                () => `no blast heard: ${JSON.stringify(perception.heard())}`);
            const heard = perception.heard();
            assert.ok(heard.some(h => h.subject === 'door (opened)' && h.direction === 'north' && !h.seen), `heard ${JSON.stringify(heard)}`);
            assert.ok(heard.some(h => h.subject === 'explosion' && h.news), `heard ${JSON.stringify(heard)}`);
            return { heard: heard.map(h => `${h.subject} (${h.text})`) };
        } finally {
            perception.stop();
            await cmd('difficulty peaceful');
        }
    });

    // A server sends a moo only now and then, so the cow is made to cry out: the walls of its pen close in on it.
    // A stopped perception is done for good, so this step listens with one of its own, made for it.
    await step('the cow in the sealed pen is heard crying out, from the north, though it is not seen', async () => {
        await face(-5, 71, -8);
        const listening = createPerception({ bot, rules: sightRules(), searchBudgetMs: Infinity });
        listening.start();
        try {
            const started = Date.now();
            const heardSince = () => listening.heard({ withinMs: Date.now() - started });
            await cmd(`fill ${HIDDEN_COW.join(' ')} ${HIDDEN_COW[0]} ${HIDDEN_COW[1] + 1} ${HIDDEN_COW[2]} stone`);
            await waitFor(() => heardSince().some(h => h.subject === 'cow' && h.direction === 'north'), 6000,
                () => `no cow heard: ${JSON.stringify(heardSince())}`);
            assert.equal(cows(listening.entities()).length, 1, 'still only the cow behind glass is seen');
            return { heard: heardSince().map(h => `${h.subject} (${h.text})`) };
        } finally {
            listening.stop();
        }
    });

    console.log(JSON.stringify({ status: 'passed', steps: results.length }));
} catch (error) {
    console.error(error);
    console.log(JSON.stringify({ status: 'failed', error: error.message, passedSteps: results.length }));
    process.exitCode = 1;
} finally {
    bot?.quit();
    await stage.stop();
    process.exit(process.exitCode ?? 0);
}
