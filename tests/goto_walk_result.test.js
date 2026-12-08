// SPDX-License-Identifier: CC0-1.0
// goToPlayer, goToNearestBlock and goToNearestEntity report whether the bot got there. A walk that found
// no way says so, rather than "You have reached" or a success, and a stop during the walk still stops them.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import registryFactory from 'prismarine-registry';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import { withAction } from '../src/agent/action_context.js';

// skills.js reads block names from mcdata.js, which loads its game data when a bot logs in. A bot pointed
// at a closed port never connects; telling it that it logged in loads the data all the same.
async function loadGameData() {
    setSettings({ ...rootSettings, host: '127.0.0.1', port: 1, auth: 'offline' });
    const mc = await import('../src/utils/mcdata.js');
    const bot = mc.initBot('GameData');
    bot.on('error', () => {});
    bot.emit('login');
    bot.end();
    return mc;
}

const noPath = () => Object.assign(new Error('No path to the goal!'), { name: 'NoPath' });

// A bot with a player, a cow and an oak log in sight, none of which it can find a way to: every route
// search comes back empty and every walk fails with `walkError`.
function botWithNoWay(mc, walkError = noPath) {
    const steve = { id: 2, type: 'player', username: 'Steve', name: 'player', position: new Vec3(10, 64, 0) };
    const cow = { id: 3, type: 'animal', name: 'cow', position: new Vec3(0, 64, 10) };
    const log = { name: 'oak_log', type: mc.getBlockId('oak_log'), position: new Vec3(-10, 64, 0) };
    const me = { id: 1, type: 'player', username: 'Andy', position: new Vec3(0.5, 64, 0.5) };
    const bot = {
        username: 'Andy', output: '', interrupt_code: false, version: rootSettings.minecraft_version,
        registry: registryFactory(rootSettings.minecraft_version),
        entity: me, entities: { 1: me, 2: steve, 3: cow }, players: { Steve: { username: 'Steve', entity: steve } },
        modes: { isOn: () => false, pause: () => {}, unpause: () => {} },
        findBlocks: ({ matching }) => ([].concat(matching).includes(log.type) ? [log.position] : []),
        blockAt: position => (position.equals(log.position) ? log : null),
        nearestEntity: match => [steve, cow].find(match) ?? null,
        pathfinder: {
            getPathFromTo: function* () { yield { result: { status: 'noPath', path: [] } }; },
            setMovements() {}, setGoal() {}, stop() {},
            goto: () => Promise.reject(walkError()),
        },
    };
    return bot;
}

test('goToPlayer says it could not reach a player it found no way to', async () => {
    const mc = await loadGameData();
    const skills = await import('../src/agent/library/skills.js');
    const bot = botWithNoWay(mc);
    assert.equal(await skills.goToPlayer(bot, 'Steve'), false);
    assert.match(bot.output, /Could not reach Steve/);
    assert.doesNotMatch(bot.output, /You have reached Steve/);
});

test('goToNearestBlock and goToNearestEntity report a walk that got nowhere', async () => {
    const mc = await loadGameData();
    const skills = await import('../src/agent/library/skills.js');
    assert.equal(await skills.goToNearestBlock(botWithNoWay(mc), 'oak_log', 2, 64), false);
    assert.equal(await skills.goToNearestEntity(botWithNoWay(mc), 'cow', 2, 64), false);
});

test('smeltItem stops when it finds no way to the furnace', async () => {
    const mc = await loadGameData();
    const skills = await import('../src/agent/library/skills.js');
    const bot = botWithNoWay(mc);
    const furnace = { name: 'furnace', type: mc.getBlockId('furnace'), position: new Vec3(12, 64, 0) };
    bot.findBlocks = ({ matching }) => ([].concat(matching).includes(furnace.type) ? [furnace.position] : []);
    bot.blockAt = position => (position.equals(furnace.position) ? furnace : null);
    const slots = [...Array(9).fill(null), { name: 'raw_iron', count: 1, type: mc.getItemId('raw_iron') }];
    bot.inventory = { slots, items: () => slots.filter(Boolean) };
    bot.openFurnace = async () => { throw new Error('opened a furnace out of reach'); };
    assert.equal(await skills.smeltItem(bot, 'raw_iron', 1), false);
    assert.match(bot.output, /Could not get to the furnace to smelt raw_iron\./);
});

test('a stop during the walk to a player still stops goToPlayer', async () => {
    const mc = await loadGameData();
    const skills = await import('../src/agent/library/skills.js');
    const controller = new AbortController();
    const bot = botWithNoWay(mc, () => {
        controller.abort(Object.assign(new Error('Action cancelled'), { code: 'interrupted' }));
        return noPath();
    });
    const owner = { id: 1, bot, controller, signal: controller.signal, cleanups: new Set() };
    await assert.rejects(withAction(owner, () => skills.goToPlayer(bot, 'Steve')), /cancelled/i);
});
