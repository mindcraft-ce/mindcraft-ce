// The world.js choke point: with the fair queries answering for a bot, every search in world.js answers
// from perception, and each through-walls switch loosens exactly one category.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import * as world from '../../src/agent/library/world.js';
import { WORLD_QUERIES } from '../../src/agent/library/world_queries.js';
import { fairQueries, registerFairPlay } from '../../src/agent/fairplay/fair_queries.js';
import { resolvePolicy, blockCategory, allowsRawBlock } from '../../src/agent/fairplay/policy.js';
import { answer } from '../helpers/slots.js';

// A raw world with things the bot can see (a log in the open) and things it can't (a buried diamond,
// a chest in a sealed room, a zombie and a player behind a wall).
function scene() {
    const block = (name, x, y, z) => ({ name, type: name.length, position: new Vec3(x, y, z) });
    const raw = [block('oak_log', 2, 64, 0), block('diamond_ore', 5, 40, 5), block('chest', -6, 60, 2), block('stone', 1, 63, 0)];
    const visibleBlocks = new Set(['2,64,0', '1,63,0']);
    const me = { id: 1, type: 'player', username: 'Fairy', position: new Vec3(0.5, 64, 0.5) };
    const cow = { id: 2, type: 'animal', name: 'cow', position: new Vec3(4, 64, 0) };
    const zombie = { id: 3, type: 'hostile', name: 'zombie', position: new Vec3(-5, 64, 0) };
    const alex = { id: 4, type: 'player', username: 'Alex', name: 'player', position: new Vec3(0, 64, -8) };
    const item = { id: 5, type: 'other', name: 'item', position: new Vec3(-2, 64, 0) };
    const arrow = { id: 6, type: 'projectile', name: 'arrow', position: new Vec3(-3, 64, 0) };
    const armorStand = { id: 7, type: 'living', name: 'armor_stand', position: new Vec3(-4, 64, 0) };
    const rawCalls = [];
    const bot = {
        username: 'Fairy', entity: me, entities: { 1: me, 2: cow, 3: zombie, 4: alex, 5: item, 6: arrow, 7: armorStand },
        findBlocks: ({ matching, count = 1, point } = {}) => {
            rawCalls.push('findBlocks');
            const origin = (point ?? bot.entity.position).floored();
            if (!origin) return [];
            return raw.filter(b => (typeof matching === 'function' ? matching(b) : [].concat(matching).includes(b.type)))
                .slice(0, count).map(b => b.position);
        },
        blockAt: pos => { rawCalls.push('blockAt'); return raw.find(b => b.position.equals(pos.floored())) ?? null; },
        nearestEntity: () => { rawCalls.push('nearestEntity'); return null; },
    };
    const perception = {
        findBlocks: ({ matching, count = 1 } = {}) => !bot.entity?.position ? []
            : raw.filter(b => visibleBlocks.has(`${b.position.x},${b.position.y},${b.position.z}`))
                .filter(b => (typeof matching === 'function' ? matching(b) : [].concat(matching).includes(b.type)))
                .slice(0, count).map(b => b.position),
        blockAt: pos => !bot.entity?.position ? null
            : raw.find(b => b.position.equals(pos.floored()) && visibleBlocks.has(`${b.position.x},${b.position.y},${b.position.z}`)) ?? null,
        believedAt: (x, y, z) => perception.blockAt(new Vec3(x, y, z)),
        entities: () => !bot.entity?.position ? [] : [cow],
    };
    return { bot, perception, rawCalls, me, cow, zombie, alex };
}

const names = blocks => blocks.map(b => b.name).sort();
const all = () => true;

test('policy: fair play is off unless chosen, strict means every rule at its fair value', () => {
    assert.equal(resolvePolicy({}).mode, 'off');
    assert.equal(resolvePolicy({}).sight, 'all');
    const strict = resolvePolicy({ fair_play: 'strict' });
    assert.equal(strict.sight, 'rays');
    assert.equal(strict.ores_through_walls, false);
    assert.ok(Object.isFrozen(strict));
});

test('policy: custom starts from strict, and typos or bad values are errors rather than silently ignored', () => {
    const custom = resolvePolicy({ fair_play: 'custom', fair_play_custom: { ores_through_walls: true, sight: 'open_face' } });
    assert.equal(custom.ores_through_walls, true);
    assert.equal(custom.sight, 'open_face');
    assert.equal(custom.mobs_through_walls, false);
    assert.throws(() => resolvePolicy({ fair_play: 'custom', fair_play_custom: { ore_through_walls: true } }), /Unknown/);
    assert.throws(() => resolvePolicy({ fair_play: 'custom', fair_play_custom: { sight: 'xray' } }), /one of/);
    assert.throws(() => resolvePolicy({ fair_play: 'custom', fair_play_custom: { hearing_radius: '16' } }), /number/);
    assert.throws(() => resolvePolicy({ fair_play: 'lenient' }), /fair_play must be/);
});

test('policy: the numeric switches take only numbers that make sense', () => {
    const custom = rules => resolvePolicy({ fair_play: 'custom', fair_play_custom: rules });
    assert.equal(resolvePolicy({ fair_play: 'strict' }).fov_degrees, 360, 'strict sees all around');
    assert.equal(resolvePolicy({ fair_play: 'off' }).fov_degrees, 360, 'off sees all around');
    assert.equal(custom({ fov_degrees: 110 }).fov_degrees, 110);
    assert.throws(() => custom({ ores_through_walls: 'yes' }), /must be a boolean/);
    assert.equal(custom({ fov_degrees: 30 }).fov_degrees, 30);
    assert.equal(custom({ fov_degrees: 70 }).fov_degrees, 70);
    assert.equal(custom({ fov_degrees: 360 }).fov_degrees, 360, 'all around');
    assert.equal(custom({ hearing_radius: 0 }).hearing_radius, 0, 'deaf is a choice');
    assert.equal(custom({ entity_distance: 32 }).entity_distance, 32);
    for (const fov of [0, -10, 29, 111, 180, 361, NaN, Infinity]) assert.throws(() => custom({ fov_degrees: fov }), /fov_degrees must be/);
    for (const radius of [-1, NaN, Infinity]) {
        assert.throws(() => custom({ hearing_radius: radius }), /hearing_radius must be/);
        assert.throws(() => custom({ entity_distance: radius }), /entity_distance must be/);
    }
});

test('policy: block categories decide which through-walls switch applies', () => {
    assert.equal(blockCategory('deepslate_diamond_ore'), 'ore');
    assert.equal(blockCategory('ancient_debris'), 'ore');
    assert.equal(blockCategory('barrel'), 'container');
    assert.equal(blockCategory('red_shulker_box'), 'container');
    assert.equal(blockCategory('red_bed'), 'station');
    assert.equal(blockCategory('oak_door'), 'station');
    assert.equal(blockCategory('sand'), 'other');
    const oresOnly = resolvePolicy({ fair_play: 'custom', fair_play_custom: { ores_through_walls: true } });
    assert.equal(allowsRawBlock(oresOnly, 'diamond_ore'), true);
    assert.equal(allowsRawBlock(oresOnly, 'chest'), false);
    assert.equal(allowsRawBlock(oresOnly, 'sand'), false);
});

test('with nothing answering for the bot, world.js behaves exactly as stock Mindcraft', () => {
    const { bot, rawCalls } = scene();
    assert.deepEqual(names(world.getNearestBlocksWhere(bot, all, 64, 10)), ['chest', 'diamond_ore', 'oak_log', 'stone']);
    assert.ok(rawCalls.includes('findBlocks'));
});

test('a bot that is not registered keeps raw behavior even with the fair queries answering for it', () => {
    const { bot } = scene();
    answer(bot, WORLD_QUERIES, fairQueries);
    assert.deepEqual(names(world.getNearestBlocksWhere(bot, all, 64, 10)), ['chest', 'diamond_ore', 'oak_log', 'stone']);
});

test('the fair queries answering for one bot leave another bot reading its raw world', () => {
    const fair = scene();
    const stock = scene();
    answer(fair.bot, WORLD_QUERIES, fairQueries);
    registerFairPlay(fair.bot, { perception: fair.perception, policy: resolvePolicy({ fair_play: 'strict' }) });
    assert.deepEqual(names(world.getNearestBlocksWhere(fair.bot, all, 64, 10)), ['oak_log', 'stone']);
    assert.deepEqual(names(world.getNearestBlocksWhere(stock.bot, all, 64, 10)), ['chest', 'diamond_ore', 'oak_log', 'stone']);
    assert.deepEqual(fair.rawCalls, [], 'the fair bot was never read raw');
});

test('under strict fair play, world.js searches never touch raw blocks or entities', () => {
    const { bot, perception, rawCalls, cow } = scene();
    answer(bot, WORLD_QUERIES, fairQueries);
    registerFairPlay(bot, { perception, policy: resolvePolicy({ fair_play: 'strict' }) });

    assert.deepEqual(names(world.getNearestBlocksWhere(bot, all, 64, 10)), ['oak_log', 'stone']);
    assert.deepEqual(world.getNearestBlocksWhere(bot, b => b.name === 'diamond_ore', 64, 1), [], 'the buried diamond is not found');
    assert.deepEqual(world.getNearbyEntities(bot, 32).map(e => e.id).sort(), [1, 2], 'itself and the cow; not the zombie');
    assert.equal(world.getNearestEntityWhere(bot, e => e.type === 'hostile', 32), null);
    assert.equal(world.getNearestEntityWhere(bot, e => e.name === 'cow', 32), cow);
    assert.deepEqual(world.getNearbyPlayers(bot, 64), [], 'Alex is behind a wall');
    assert.equal(world.getBlockAtPosition(bot, 0.5, -1, -0.5).name, 'stone', 'a seen block next to the bot reads normally');
    assert.deepEqual(rawCalls, [], 'no raw search, block read, or entity read happened');
});

test('each through-walls switch loosens exactly its own category', () => {
    const cases = [
        [{ ores_through_walls: true }, ['diamond_ore', 'oak_log', 'stone'], [1, 2]],
        [{ containers_through_walls: true }, ['chest', 'oak_log', 'stone'], [1, 2]],
        [{ stations_through_walls: true }, ['oak_log', 'stone'], [1, 2]],
        [{ mobs_through_walls: true }, ['oak_log', 'stone'], [1, 2, 3]],
        [{ players_through_walls: true }, ['oak_log', 'stone'], [1, 2, 4]],
        [{ sight: 'all' }, ['chest', 'diamond_ore', 'oak_log', 'stone'], [1, 2]],
    ];
    for (const [custom, blocks, entityIds] of cases) {
        const { bot, perception } = scene();
        answer(bot, WORLD_QUERIES, fairQueries);
        registerFairPlay(bot, { perception, policy: resolvePolicy({ fair_play: 'custom', fair_play_custom: custom }) });
        const label = JSON.stringify(custom);
        assert.deepEqual(names(world.getNearestBlocksWhere(bot, all, 64, 10)), blocks, label);
        assert.deepEqual(world.getNearbyEntities(bot, 64).map(e => e.id).sort(), entityIds, label);
    }
});

test('raw entities allowed by a switch still respect the entity distance', () => {
    const { bot, perception } = scene();
    answer(bot, WORLD_QUERIES, fairQueries);
    registerFairPlay(bot, { perception, policy: resolvePolicy({ fair_play: 'custom', fair_play_custom: { mobs_through_walls: true, entity_distance: 3 } }) });
    assert.deepEqual(world.getNearbyEntities(bot, 64).map(e => e.id).sort(), [1, 2], 'the zombie is 5 blocks away');
});

test('a bot not yet in the world knows of no blocks or mobs, even with switches that let them through walls', () => {
    const { bot, perception, rawCalls } = scene();
    answer(bot, WORLD_QUERIES, fairQueries);
    registerFairPlay(bot, {
        perception,
        policy: resolvePolicy({
            fair_play: 'custom',
            fair_play_custom: {
                ores_through_walls: true,
                containers_through_walls: true,
                mobs_through_walls: true,
                players_through_walls: true,
            },
        }),
    });

    for (const unspawned of [null, { id: 1 }]) {
        bot.entity = unspawned; // before the first spawn, or between a death and the respawn
        assert.deepEqual(fairQueries.entities(bot), []);
        assert.equal(fairQueries.nearestEntity(bot), null);
        assert.equal(world.getNearestEntityWhere(bot, all, 64), null);
        assert.deepEqual(world.getNearbyEntities(bot, 64), []);
        assert.deepEqual(world.getNearbyPlayers(bot, 64), []);
        assert.deepEqual(fairQueries.findBlocks(bot), []);
        assert.deepEqual(world.getNearestBlocksWhere(bot, all, 64, 10), []);
        assert.equal(fairQueries.blockAt(bot, new Vec3(5, 40, 5)), null);
        assert.equal(fairQueries.believedAt(bot, new Vec3(5, 40, 5)), null);
    }
    assert.deepEqual(rawCalls, [], 'no raw block or entity query ran before the bot had a position');
});

test('tracked entities whose position has not arrived yet are skipped rather than crashing through-walls queries', () => {
    const { bot, perception, cow, zombie } = scene();
    answer(bot, WORLD_QUERIES, fairQueries);
    bot.entities[99] = { id: 99, type: 'hostile', name: 'skeleton', position: undefined };
    bot.entities[100] = { id: 100, type: 'player', username: 'PendingPlayer', position: null };
    registerFairPlay(bot, {
        perception,
        policy: resolvePolicy({
            fair_play: 'custom',
            fair_play_custom: { mobs_through_walls: true, players_through_walls: true },
        }),
    });

    assert.deepEqual(fairQueries.entities(bot).map(e => e.id).sort((a, b) => a - b), [1, 2, 3, 4]);
    assert.equal(fairQueries.nearestEntity(bot, e => e.type === 'hostile'), zombie);
    assert.equal(world.getNearestEntityWhere(bot, e => e.name === 'cow', 32), cow);
});
