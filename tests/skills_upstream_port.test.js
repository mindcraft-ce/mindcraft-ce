// Regression coverage for the upstream pathfinding, survival and combat skills ported into
// Mindcraft-CE's library: helpers work through world.js (so fair play still applies), CE rules stay
// intact (unknown blocks, armor excluded from inventory counts, creepers left to retreat), and the new
// water, shelter, weapon, death-memory and door helpers behave as documented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import * as world from '../src/agent/library/world.js';
import * as skills from '../src/agent/library/skills.js';
import { isBabyPiglin, isHarmless, isHostile, isNeutral, noteAggro } from '../src/agent/library/mobs.js';
import { WORLD_QUERIES } from '../src/agent/library/world_queries.js';
import { answer } from './helpers/slots.js';
import { setSettings } from '../src/agent/settings.js';
import { initBot } from '../src/utils/mcdata.js';
import rootSettings from '../settings.js';

const block = (name, position, extra = {}) => ({
    name, position, boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]], diggable: true,
    getProperties: () => ({}), canHarvest: () => true, ...extra,
});

let gameData;
async function loadGameData() {
    if (!gameData) {
        setSettings({ ...rootSettings, minecraft_version: '1.21.11', host: '127.0.0.1', port: 1, auth: 'offline' });
        const mc = await import('../src/utils/mcdata.js');
        const bot = mc.initBot('GameData');
        bot.on('error', () => {});
        bot.emit('login');
        bot.end();
        gameData = mc;
    }
    return gameData;
}

// ---- world.isEasyPath ---------------------------------------------------------------------------------

function pathBot(slices) {
    const bot = {
        registry: minecraftData('1.21.11'),
        entity: { position: new Vec3(0, 64, 0), onGround: true },
        pathfinder: {
            getPathFromTo: function* (_movements, _start, _goal, options) {
                this.options = options;
                for (const result of slices) {
                    yield { result };
                    if (result.status !== 'partial') return;
                }
            },
        },
    };
    return bot;
}

test('world.isEasyPath accepts a short plain walk and rejects drops or long detours', async () => {
    const target = { position: new Vec3(4, 64, 0) };
    const nodes = (...points) => points.map(p => ({ x: p[0], y: p[1], z: p[2], toBreak: [], toPlace: [] }));
    const short = pathBot([{ status: 'success', path: nodes([1, 64, 0], [2, 64, 0], [3, 64, 0], [4, 64, 0]) }]);
    assert.equal(await world.isEasyPath(short, target), true);
    const drop = pathBot([{ status: 'success', path: nodes([1, 64, 0], [1, 62, 0], [2, 62, 0]) }]);
    assert.equal(await world.isEasyPath(drop, target), false);
    const ladder = pathBot([{ status: 'success', path: nodes([1, 65, 0], [1, 66, 0]) }]);
    assert.equal(await world.isEasyPath(ladder, target), false);
    const detour = pathBot([{ status: 'success', path: Array.from({ length: 20 }, (_, i) => ({ x: i, y: 64, z: 0, toBreak: [], toPlace: [] })) }]);
    assert.equal(await world.isEasyPath(detour, target), false);
    const noPath = pathBot([{ status: 'noPath', path: [] }]);
    assert.equal(await world.isEasyPath(noPath, target), false);
});

// ---- torch failure memory -----------------------------------------------------------------------------

test('a failed torch spot is remembered and not tried again', async () => {
    await loadGameData();
    const bot = {
        output: '', interrupt_code: false, modes: { isOn: () => true },
        entity: { position: new Vec3(1.5, 64, 2.5) },
        inventory: { findInventoryItem: name => (name === 'torch' ? { name: 'torch', type: 50 } : null) },
        blockAt: pos => ({ name: pos.y < 64 ? 'stone' : 'air', position: pos }),
        findBlocks: () => [],
        placeBlock: () => Promise.reject(new Error('cannot place on leaves')),
    };
    assert.equal(await skills.placeTorchHere(bot), false);
    assert.equal(world.shouldPlaceTorch(bot), false, 'the failed spot is left alone');
    bot.torch_failed.clear();
    assert.equal(world.shouldPlaceTorch(bot), true, 'another failure set would allow a retry');
});

// ---- mob classification -------------------------------------------------------------------------------

test('mobs keep CE calm rules while adding neutral/provoked and baby piglin rules', () => {
    const e = (name, type, metadata = {}) => ({ id: Math.random(), name, type, metadata });
    assert.equal(isHostile(e('zombie', 'hostile')), true);
    assert.equal(isHostile(e('enderman', 'hostile')), false);
    assert.equal(isHostile(e('copper_golem', 'mob')), false);
    assert.equal(isHostile(e('allay', 'hostile')), false);
    assert.equal(isHostile(e('pufferfish', 'mob')), false);
    assert.equal(isHostile(e('piglin', 'hostile')), true);
    assert.equal(isBabyPiglin(e('piglin', 'hostile', { 17: true })), true);
    assert.equal(isHostile(e('piglin', 'hostile', { 17: true })), false);
    assert.equal(isNeutral(e('wolf', 'animal')), true);
    assert.equal(isHarmless(e('cow', 'animal')), true);
    assert.equal(isHarmless(e('wolf', 'animal')), false);
    assert.equal(isHarmless(e('hoglin', 'animal')), false);
    const wolf = e('wolf', 'animal');
    assert.equal(isHostile(wolf), false);
    noteAggro(wolf, 1000);
    assert.equal(isHostile(wolf), true, 'a mob that hurt the bot is an enemy');
});

// ---- weapons and water ---------------------------------------------------------------------------------

test('bestWeapon ranks by damage per second and falls back to tools', () => {
    const items = (...names) => ({ inventory: { items: () => names.map(name => ({ name })) } });
    assert.equal(skills.bestWeapon(items('stone_sword', 'diamond_sword')).name, 'diamond_sword');
    assert.equal(skills.bestWeapon(items('wooden_axe', 'iron_sword')).name, 'iron_sword');
    assert.equal(skills.bestWeapon(items('stone_pickaxe', 'diamond_sword'), false).name, 'diamond_sword');
    assert.equal(skills.bestWeapon(items('stone_pickaxe', 'diamond_shovel'), false), null);
    assert.equal(skills.bestWeapon(items('stone_pickaxe'), false), null);
    assert.equal(skills.bestWeapon(items('stone_pickaxe')).name, 'stone_pickaxe');
    assert.equal(skills.hasMeleeWeapon(items('wooden_shovel')), false);
    assert.equal(skills.hasMeleeWeapon(items('stone_axe')), true);
    assert.equal(skills.bestWeapon(items('copper_sword')).name, 'copper_sword');
    assert.equal(skills.bestWeapon(items('copper_pickaxe')).name, 'copper_pickaxe');
    assert.equal(skills.bestWeapon(items('copper_pickaxe'), false), null);
});

test('water blocks include seagrass, kelp, waterlogged blocks and bubble columns', () => {
    const b = (name, box = 'empty', props = {}) => ({ name, boundingBox: box, getProperties: () => props });
    assert.equal(skills.isWaterBlock(b('water')), true);
    assert.equal(skills.isWaterBlock(b('seagrass')), true);
    assert.equal(skills.isWaterBlock(b('kelp_plant')), true);
    assert.equal(skills.isWaterBlock(b('bubble_column')), true);
    assert.equal(skills.isWaterBlock(b('glow_lichen', 'empty', { waterlogged: true })), true);
    assert.equal(skills.isWaterBlock(b('stone', 'block')), false);
    assert.equal(skills.isWaterBlock(null), false);

    const column = [
        { name: 'water', boundingBox: 'empty' }, { name: 'kelp_plant', boundingBox: 'empty' },
        { name: 'water', boundingBox: 'empty' }, { name: 'air', boundingBox: 'empty' },
        { name: 'stone', boundingBox: 'block' }, { name: 'stone', boundingBox: 'block' }, { name: 'stone', boundingBox: 'block' },
    ];
    const bot = {
        entity: { position: new Vec3(0, 63, 0) },
        blockAt: pos => column[pos.y - 64] ?? { name: 'air', boundingBox: 'empty' },
    };
    assert.equal(skills.waterOpensAbove(bot), true);
    assert.equal(skills.waterDepthAbove(bot), 3);
    const roofed = {
        entity: { position: new Vec3(0, 63, 0) },
        blockAt: pos => (pos.y >= 65 ? { name: 'stone', boundingBox: 'block' } : { name: 'water', boundingBox: 'empty' }),
    };
    assert.equal(skills.waterOpensAbove(roofed), false);
    assert.equal(skills.waterDepthAbove(roofed), -1);
});

test('ownAir reads the bot entity metadata and remembers death places', () => {
    const bot = new EventEmitter();
    bot.entity = { position: new Vec3(0, 64, 0), metadata: { 1: 300 } };
    bot.registry = minecraftData('1.21.11');
    bot.lastTarget = null;
    skills.ownAir(bot);
    assert.equal(bot.oxygenLevel, 20);
    bot.entity.metadata[1] = 60;
    assert.equal(bot.oxygenLevel, 4);
    bot.emit('death');
    assert.equal(bot.oxygenLevel, 20, 'air is full again after respawn');

    const deathBot = new EventEmitter();
    deathBot.entity = { position: new Vec3(4, 64, 4) };
    deathBot.lastTarget = null;
    skills.rememberDeaths(deathBot);
    deathBot.emit('death');
    assert.equal(skills.nearRecentDeath(deathBot, new Vec3(5, 64, 5)), true);
    assert.equal(skills.nearRecentDeath(deathBot, new Vec3(40, 64, 40)), false);
});

// ---- combat helpers and fair-play entity queries -------------------------------------------------------

test('archerInSight and flyersInSight query entities through world queries', () => {
    const bot = {
        entity: { id: 1, position: new Vec3(0, 64, 0), eyeHeight: 1.62, height: 1.8 },
        entities: {
            1: { id: 1, type: 'player', username: 'Bot', position: new Vec3(0, 64, 0) },
            2: { id: 2, name: 'skeleton', type: 'hostile', position: new Vec3(6, 64, 0), height: 1.9, isValid: true },
            9: { id: 9, name: 'ghast', type: 'hostile', position: new Vec3(12, 70, 0), height: 4, isValid: true },
        },
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
    };
    // A fair provider that only reveals the skeleton and the bot: the raw ghast must not show up.
    answer(bot, WORLD_QUERIES, { entities: bot => [
        bot.entities[1],
        { ...bot.entities[9], name: 'ghast_hidden' },
    ] });
    assert.equal(skills.archerInSight(bot, 16), null, 'the hidden skeleton is not seen');
    assert.deepEqual(skills.flyersInSight(bot, 40), [], 'the hidden ghast is not seen');
    answer(bot, WORLD_QUERIES, { entities: bot => Object.values(bot.entities) });
    assert.equal(skills.archerInSight(bot, 16)?.name, 'skeleton');
    assert.equal(skills.flyersInSight(bot, 40)[0]?.name, 'ghast');
});

test('every skeleton that carries a bow is an archer', () => {
    for (const name of ['skeleton', 'stray', 'bogged', 'parched']) {
        const bot = {
            entity: { id: 1, position: new Vec3(0, 64, 0), eyeHeight: 1.62, height: 1.8 },
            entities: { 2: { id: 2, name, type: 'hostile', position: new Vec3(6, 64, 0), height: 1.9, isValid: true } },
            blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
        };
        assert.equal(skills.archerInSight(bot, 16)?.name, name, `${name} shoots`);
        assert.deepEqual(skills.archersInSight(bot, 16).map(e => e.name), [name], `${name} is fought as an archer`);
    }
});

test('armourPoints counts worn armor; packThreat weights walkers and flags shooters', () => {
    const bot = {
        inventory: { slots: [] },
        entity: { position: new Vec3(0, 64, 0) },
        entities: {},
    };
    bot.blockAt = () => ({ name: 'air', boundingBox: 'empty' });
    bot.inventory.slots[5] = { name: 'iron_helmet' };
    bot.inventory.slots[6] = { name: 'diamond_chestplate' };
    assert.equal(skills.armourPoints(bot), 2 + 8);
    bot.inventory.slots[5] = { name: 'copper_helmet' };
    bot.inventory.slots[6] = { name: 'copper_chestplate' };
    bot.inventory.slots[7] = { name: 'copper_leggings' };
    bot.inventory.slots[8] = { name: 'copper_boots' };
    assert.equal(skills.armourPoints(bot), 2 + 4 + 3 + 1);
    const z1 = { id: 5, name: 'zombie', type: 'hostile', position: new Vec3(4, 64, 0) };
    const z2 = { id: 6, name: 'zombie', type: 'hostile', position: new Vec3(5, 64, 0) };
    const pillager = { id: 7, name: 'pillager', type: 'hostile', position: new Vec3(6, 64, 0) };
    bot.entities = { 5: z1, 6: z2, 7: pillager };
    const threat = skills.packThreat(bot, 12);
    assert.equal(threat.threat, 1.5);
    assert.equal(threat.other, true);
    assert.equal(skills.isSheltered(bot), false);
});

test('farCube leaves calm cubes alone unless it was hurt by one and aggression is on', () => {
    const cube = { name: 'magma_cube', position: new Vec3(4, 64, 0), metadata: {} };
    const bot = { entity: { position: new Vec3(0, 64, 0) }, lastDamageTime: -Infinity, modes: { isOn: () => false } };
    assert.equal(skills.farCube(bot, cube), true);
    bot.lastDamageTime = Date.now();
    assert.equal(skills.farCube(bot, { ...cube, position: new Vec3(2, 64, 0) }), false);
    bot.lastDamageTime = -Infinity;
    bot.modes = { isOn: name => name === 'aggression' };
    assert.equal(skills.farCube(bot, { ...cube, position: new Vec3(6, 64, 0) }), false);
    bot.modes = { isOn: () => false };
    assert.equal(skills.aloft(bot, { name: 'ghast', position: new Vec3(0, 72, 0), height: 4 }), true);
    assert.equal(skills.aloft(bot, { name: 'skeleton', position: new Vec3(0, 72, 0) }), false);
    assert.equal(skills.inMidAir({ blockAt: () => ({ name: 'air', boundingBox: 'empty' }) }, cube), true);
    assert.equal(skills.inMidAir({ blockAt: () => null }, cube), false, 'unloaded is not known to be open air');
});

test('stay pauses wandering modes by default and everything in strict mode', async () => {
    const makeBot = () => {
        const paused = [];
        return {
            paused,
            bot: {
                output: '', interrupt_code: false, entity: { position: new Vec3(0, 64, 0) },
                modes: { exists: () => true, isOn: () => false, pause: name => paused.push(name) },
            },
        };
    };
    const normal = makeBot();
    await skills.stay(normal.bot, 0);
    assert.deepEqual(normal.paused, ['unstuck', 'hunting', 'torch_placing', 'item_collecting', 'elbow_room']);
    const strict = makeBot();
    await skills.stay(strict.bot, 0, true);
    assert.ok(strict.paused.includes('self_preservation'));
    assert.ok(strict.paused.includes('self_defense'));
    assert.ok(strict.paused.includes('cowardice'));
    assert.ok(strict.paused.includes('aggression'));
    assert.ok(normal.bot.output.includes('Stayed for'));
});

test('moveAwayFromEntity measures from the middle of a cell and supports several entities', async () => {
    let goal = null;
    const bot = {
        output: '', registry: minecraftData('1.21.11'), entity: { position: new Vec3(0.5, 64, 0.5) },
        // The walk ends where the goal is met for both entities.
        pathfinder: { setMovements() {}, goto: g => { goal = g; bot.entity.position = new Vec3(6.5, 64, 0.5); return Promise.resolve(); } },
    };
    const one = { position: new Vec3(1.5, 64, 0.5) };
    const two = { position: new Vec3(0.5, 64, 10.5) };
    assert.equal(await skills.moveAwayFromEntity(bot, one, 4, [two]), true);
    assert.equal(goal.hasChanged(), false);
    assert.equal(goal.isEnd(new Vec3(0, 64, 0)), false, 'on the cell under the entity is not away');
    assert.equal(goal.isEnd(new Vec3(6, 64, 0)), true);
    assert.equal(goal.isEnd(new Vec3(1, 64, 7)), false, 'still within range of the second entity');
});

// ---- shelter, doors and bucket helpers ----------------------------------------------------------------

test('isSheltered recognizes a closed cell and standsOpen reads the door frame', () => {
    const cells = new Map();
    const set = (x, y, z, name) => cells.set(`${x},${y},${z}`, block(name, new Vec3(x, y, z)));
    set(0, 63, 0, 'stone');
    set(0, 66, 0, 'stone');
    for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { set(x, 64, z, 'dirt'); set(x, 65, z, 'dirt'); }
    const bot = {
        entity: { position: new Vec3(0.5, 64, 0.5) },
        blockAt: pos => cells.get(`${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`) ?? { name: 'air', boundingBox: 'empty' },
    };
    assert.equal(skills.isSheltered(bot), true);
    cells.delete('1,64,0');
    assert.equal(skills.isSheltered(bot), false);

    // A door in a frame running east-west: shut when its panel runs along z (facing north/south).
    const frameBot = {
        blockAt: pos => ({ name: pos.z === 0 ? 'stone' : 'air', boundingBox: pos.z === 0 ? 'block' : 'empty' }),
    };
    const door = open => ({ name: 'oak_door', position: new Vec3(0, 64, 0), getProperties: () => ({ facing: 'north', open }) });
    assert.equal(skills.standsOpen(frameBot, door(false)), false);
    assert.equal(skills.standsOpen(frameBot, door(true)), true);
    assert.equal(skills.closable({ name: 'spruce_door' }), true);
    assert.equal(skills.closable({ name: 'iron_door' }), false);
    assert.equal(skills.closable({ name: 'oak_trapdoor' }), true);
    assert.equal(skills.closable({ name: 'iron_trapdoor' }), false);
    assert.equal(skills.isTrapdoor({ name: 'oak_trapdoor' }), true);
});

test('filling a bucket from a visible source verifies the full bucket', async () => {
    const source = block('water', new Vec3(2, 64, 0), {
        boundingBox: 'empty', metadata: 0, getProperties: () => ({ level: 0 }),
    });
    let hasWaterBucket = false;
    const bot = {
        output: '', interrupt_code: false,
        entity: { position: new Vec3(0.5, 64, 0.5), height: 1.62, onGround: true, isInWater: false, isInLava: false },
        game: { gameMode: 'survival' },
        inventory: {
            items: () => hasWaterBucket ? [{ name: 'water_bucket', count: 1 }] : [{ name: 'bucket', count: 1 }],
            slots: [{ name: 'bucket', count: 1 }],
            findInventoryItem: name => (name === 'water_bucket' && hasWaterBucket ? { name } : name === 'bucket' && !hasWaterBucket ? { name: 'bucket' } : null),
        },
        blockAt: pos => {
            if (Math.floor(pos.x) === 2 && Math.floor(pos.y) === 64 && Math.floor(pos.z) === 0) return { ...source, position: new Vec3(2, 64, 0) };
            if (pos.y < 64) return block('stone', new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)), { boundingBox: 'block', shapes: [[0, 0, 0, 1, 1, 1]] });
            return { name: 'air', boundingBox: 'empty', position: pos, shapes: [], getProperties: () => ({}) };
        },
        lookAt: async () => {},
        waitForTicks: async () => {},
        equip: async () => {},
        activateItem: () => { hasWaterBucket = true; },
        deactivateItem: () => {},
    };
    assert.equal(await skills.useToolOnBlock(bot, 'bucket', source), true);
    assert.match(bot.output, /Filled a bucket with water/);
});

test('goToGoal names blocks it has no tool to dig when a path fails', async () => {
    await loadGameData();
    const registry = minecraftData('1.21.11');
    const stone = {
        name: 'stone', type: registry.blocksByName.stone.id, position: new Vec3(1, 64, 0),
        harvestTools: { [registry.itemsByName.wooden_pickaxe.id]: true },
        // as a real block answers it: only a tool in harvestTools harvests it
        canHarvest: (tool) => Boolean(tool != null && stone.harvestTools[tool]),
    };
    const bot = {
        registry, version: '1.21.11', game: { minY: -64, gameMode: 'survival' },
        entity: { position: new Vec3(0, 64, 0), onGround: true, isInWater: false },
        output: '', interrupt_code: false,
        inventory: { items: () => [], slots: [] },
        modes: { isOn: () => false, pause() {}, unpause() {} },
        blockAt: () => null,
        pathfinder: {
            getPathFromTo: function* (movements) {
                // The search examines the stone wall and finds it cannot harvest it, then fails.
                movements.safeToBreak(stone);
                yield { result: { status: 'noPath', path: [] } };
            },
            setMovements() {}, setGoal() {}, stop() {},
            goto: () => Promise.reject(Object.assign(new Error('No path to the goal!'), { name: 'NoPath' })),
        },
    };
    const goal = { isEnd: () => false, heuristic: () => 3 };
    // goToGoal rethrows NoPath; it is caught here to inspect the log.
    let threw = false;
    try { await skills.goToGoal(bot, goal); } catch (err) { threw = err.name === 'NoPath'; }
    assert.equal(threw, true);
    assert.match(bot.output, /no tool that can mine stone/);
});
