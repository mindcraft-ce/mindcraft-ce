// Decision-relevant local block probes and scan commands follow the fair-play provider instead of raw bot.blockAt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { fixtureWorld, stubBot, NO_BUDGETS } from './helpers/fixture_world.js';
import { setWorldQueries } from '../src/agent/library/world_queries.js';
import { fairQueries, registerFairPlay, unregisterFairPlay } from '../src/agent/fairplay/fair_queries.js';
import { resolvePolicy } from '../src/agent/fairplay/policy.js';
import { createPerception } from '../src/agent/perception/perception.js';
import * as skills from '../src/agent/library/skills.js';
import { getCommand } from '../src/agent/commands/index.js';

const block = (name, box = 'block') => ({
    name, boundingBox: box, shapes: box === 'block' ? [[0, 0, 0, 1, 1, 1]] : [], diggable: true,
    getProperties: () => ({}),
});

test('isSheltered and inMidAir follow the world query provider', t => {
    const cells = new Map();
    const set = (x, y, z, name) => cells.set(`${x},${y},${z}`, block(name, name === 'air' ? 'empty' : 'block'));
    set(0, 0, 0, 'stone');
    set(0, 3, 0, 'stone');
    for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { set(x, 1, z, 'dirt'); set(x, 2, z, 'dirt'); }
    const bot = {
        entity: { position: new Vec3(0.5, 1, 0.5) },
        blockAt: pos => cells.get(`${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`)
            ?? block('air', 'empty'),
    };
    assert.equal(skills.isSheltered(bot), true, 'raw provider sees the enclosed cell');
    setWorldQueries({ blockAt: () => null, whyNoBlock: () => 'unseen' });
    t.after(() => setWorldQueries(null));
    assert.equal(skills.isSheltered(bot), false, 'provider hides the walls/roof');
    assert.equal(skills.inMidAir(bot, { position: new Vec3(0, 64, 0) }), false, 'unseen air is not assumed open');
});

test('a strict fair-play bot does not bunker on deep ground it has never seen', async t => {
    const land = fixtureWorld({ min: [-8, -8, -8], max: [8, 8, 8] });
    land.fill('dirt', [-1, 0, -1], [1, -1, 1]);
    land.set('stone', 0, -2, 0);
    const prepare = () => {
        const bot = stubBot(land, { position: [0.5, 1, 0.5] });
        Object.assign(bot, {
            health: 20, food: 20, interrupt_code: false,
            entity: Object.assign(bot.entity, { onGround: true }),
            inventory: { items: () => [], slots: [], emptySlotCount: () => 36 },
            modes: { exists: () => true, isOn: () => false, pause() {}, unpause() {} },
            pathfinder: { movements: null, setGoal() {}, setMovements() {} },
            setControlState() {}, clearControlStates() {},
            digTime: () => 50,
        });
        bot.dug = 0;
        bot.dig = async target => {
            bot.dug++;
            if (target?.position) bot.entity.position = target.position.clone();
            bot.interrupt_code = true;
            return true;
        };
        return bot;
    };

    const fairBot = prepare();
    const policy = resolvePolicy({ fair_play: 'strict' });
    const perception = createPerception({ bot: fairBot, rules: policy, getStateId: land.getStateId, ...NO_BUDGETS });
    registerFairPlay(fairBot, { perception, policy });
    setWorldQueries(fairQueries);
    t.after(() => { setWorldQueries(null); unregisterFairPlay(fairBot); });
    // The top block under its feet is touched, but the deeper dirt and side cells of the bunker are hidden.
    assert.equal(await skills.digIn(fairBot), false);
    assert.equal(fairBot.dug, 0, 'it did not dig into unseen ground');

    // With raw queries the same bot would consider the bunker available and start digging.
    setWorldQueries(null);
    const rawBot = prepare();
    assert.equal(await skills.digIn(rawBot), false, 'digIn still reports not sheltered after interrupting');
    assert.ok(rawBot.dug >= 1, 'raw queries see the full bunker column');
});

test('strict fair-play !blockAt and !scanBlocks do not reveal a buried diamond ore', t => {
    const land = fixtureWorld({ min: [-8, -6, -8], max: [8, 8, 8] });
    land.fill('stone', [-8, 0, -8], [8, 0, 8]);
    land.fill('stone', [2, 1, -1], [4, 3, 1]);
    land.set('diamond_ore', 3, 2, 0);
    const bot = stubBot(land, { position: [0.5, 1, 0.5] });
    const policy = resolvePolicy({ fair_play: 'strict' });
    const perception = createPerception({ bot, rules: policy, getStateId: land.getStateId, ...NO_BUDGETS });
    registerFairPlay(bot, { perception, policy });
    setWorldQueries(fairQueries);
    t.after(() => { setWorldQueries(null); unregisterFairPlay(bot); });

    const agent = { bot };
    const blockText = getCommand('!blockAt').perform(agent, 3, 2, 0);
    assert.match(blockText, /has not been seen/);
    assert.doesNotMatch(blockText, /diamond_ore/);
    const scan = getCommand('!scanBlocks').perform(agent, 2, 1, -1, 4, 3, 1);
    assert.match(scan, /stone/);
    assert.doesNotMatch(scan, /diamond_ore/);
    assert.match(scan, /unseen/);
});
