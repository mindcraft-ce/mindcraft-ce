// Mindcraft-CE's building tools under fair play: inspectBlock, inspectBlocks and inspectBuilding read what the bot
// knows, so a block buried out of sight comes back as unseen, never as the block the server sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setWorldQueries } from '../../src/agent/library/world_queries.js';
import { createPerception } from '../../src/agent/perception/perception.js';
import { fairQueries, registerFairPlay, unregisterFairPlay } from '../../src/agent/fairplay/fair_queries.js';
import { resolvePolicy } from '../../src/agent/fairplay/policy.js';
import { executeTool } from '../../src/agent/commands/tool_registry.js';
import { setSettings } from '../../src/agent/settings.js';
import { fixtureWorld, stubBot, NO_BUDGETS } from '../helpers/fixture_world.js';
import mcData from 'minecraft-data';

// Sees all round, so the test doesn't hang on which way the bot faces; walls still block the view.
const ALL_ROUND = resolvePolicy({ fair_play: 'custom', fair_play_custom: { fov_degrees: 360 } });

// A stone floor the bot stands on at y 1, a stair in the open beside it, and one buried under the floor.
function setup(t, { fair = true } = {}) {
    setSettings({ building_tools: true });
    const w = fixtureWorld({ min: [-8, -6, -8], max: [8, 8, 8] });
    w.fill('stone', [-8, -5, -8], [8, 0, 8]);
    w.set('oak_stairs', 2, 1, 0);
    w.set('oak_stairs', 2, -3, 0);
    const bot = stubBot(w);
    const perception = createPerception({ bot, rules: ALL_ROUND, getStateId: w.getStateId, ...NO_BUDGETS });
    if (fair) {
        registerFairPlay(bot, { perception, policy: ALL_ROUND });
        setWorldQueries(fairQueries);
    }
    t.after(() => { setWorldQueries(null); unregisterFairPlay(bot); });
    const agent = { bot, actions: { runAction: async (_label, fn) => await fn() } };
    const tool = async (name, args) => JSON.parse(await executeTool(agent, name, args));
    return { agent, bot, tool };
}

test('inspectBlock: a block in view is read, one buried under the floor is unseen', async t => {
    const s = setup(t);
    const open = await s.tool('inspectBlock', { x: 2, y: 1, z: 0 });
    assert.equal(open.name, 'oak_stairs');
    assert.equal(open.loaded, true);
    const buried = await s.tool('inspectBlock', { x: 2, y: -3, z: 0 });
    assert.equal(buried.seen, false);
    assert.equal(buried.loaded, false);
    assert.equal(buried.name, undefined, 'nothing of what the server sent');
});

test('inspectBlocks counts what it hasn\'t seen apart, and finds only the stair in view', async t => {
    const s = setup(t);
    const found = await s.tool('inspectBlocks', { x: 2, y: -1, z: 0, radius: 2, type: 'oak_stairs' });
    assert.deepEqual(found.blocks.map(b => b.position), [{ x: 2, y: 1, z: 0 }]);
    assert.ok(found.unseen > 0);
    assert.equal(found.unloaded, 0);
});

test('inspectBuilding marks unseen cells as unseen in its palette', async t => {
    const s = setup(t);
    const grid = await s.tool('inspectBuilding', { minX: 2, minY: -3, minZ: 0, maxX: 2, maxY: 1, maxZ: 0 });
    const at = y => grid.palette.find(p => p.id === grid.layers[y + 3].rows[0]);
    assert.equal(at(1).name, 'oak_stairs');
    assert.equal(at(-3).unseen, true);
    assert.equal(grid.palette.find(p => p.name === 'oak_stairs').count, 1, 'the buried stair is not counted');
});

test('with fair play off, the tools read the world as the server sent it', async t => {
    const s = setup(t, { fair: false });
    const buried = await s.tool('inspectBlock', { x: 2, y: -3, z: 0 });
    assert.equal(buried.name, 'oak_stairs');
    assert.equal(buried.seen, undefined);
});

test('placeBlockAt answers nothing about an unseen spot: no "Already matches" for a buried block', async t => {
    const s = setup(t);
    let placing = 0;
    s.bot.modes = { isOn: () => false };
    s.agent.actions.runAction = async () => { placing++; return { status: 'placing' }; };
    const buried = await executeTool(s.agent, 'placeBlockAt', { type: 'oak_stairs', x: 2, y: -3, z: 0 });
    assert.equal(placing, 1, 'it goes to place, as at any spot it has not seen');
    assert.doesNotMatch(JSON.stringify(buried), /Already matches/);
    const open = await executeTool(s.agent, 'placeBlockAt', { type: 'oak_stairs', x: 2, y: 1, z: 0 });
    assert.match(open.text, /Already matches/, 'a stair in view is still recognised');
    assert.equal(placing, 1);
});

// A door's two halves under a provider that has seen every cell but those in `unseen`; /setblock writes into it.
function doorWorld(t) {
    setSettings({ building_tools: true });
    const world = new Map(), sent = [], unseen = new Set();
    const at = (name, properties = {}) => ({ name, getProperties: () => properties });
    const key = ({ x, y, z }) => `${x},${y},${z}`;
    const parse = message => { const [, x, y, z, spec] = message.split(' '); const [name, states = ''] = spec.split('[');
        return [`${x},${y},${z}`, at(name, Object.fromEntries(states.replace(']', '').split(',').filter(Boolean).map(s => s.split('='))))]; };
    const live = pos => world.get(key(pos)) || at('air');
    setWorldQueries({
        blockAt: (_bot, pos) => unseen.has(key(pos)) ? null : live(pos),
        believedAt: (_bot, pos) => unseen.has(key(pos)) ? null : live(pos),
        whyNoBlock: (_bot, pos) => unseen.has(key(pos)) ? 'unseen' : 'unloaded',
    });
    t.after(() => setWorldQueries(null));
    const bot = { registry: mcData('1.21.11'), modes: { isOn: () => true }, output: '', blockAt: live,
        chat: message => { sent.push(message); world.set(...parse(message)); } };
    return { agent: { bot, actions: { runAction: async (_label, fn) => await fn() } }, world, sent, unseen, at };
}

test('placeBlockAt won\'t call a door in place when the bot hasn\'t seen its other half', async t => {
    const { agent, world, sent, unseen, at } = doorWorld(t);
    const states = { facing: 'east', hinge: 'left', open: false, powered: false };
    world.set('1,64,2', at('oak_door', { ...states, half: 'lower' }));
    world.set('1,65,2', at('oak_door', { ...states, half: 'upper' }));
    unseen.add('1,65,2');
    const door = await executeTool(agent, 'placeBlockAt', { type: 'oak_door', x: 1, y: 64, z: 2, properties: { facing: 'east' } });
    assert.equal(door.status, 'failed', door.text);
    assert.equal(door.code, 'unseen', 'not unloaded: the chunk is there, the bot just hasn\'t looked');
    assert.match(door.text, /1, 65, 2/);
    assert.doesNotMatch(door.text, /Already matches/);
    assert.deepEqual(sent, []);
});

test('cheat placeBlockAt sets a door whose other half\'s spot the bot hasn\'t seen, as it does the target', async t => {
    const { agent, sent, unseen } = doorWorld(t);
    unseen.add('1,65,2');
    const door = await executeTool(agent, 'placeBlockAt', { type: 'oak_door', x: 1, y: 64, z: 2, properties: { facing: 'east' } });
    assert.deepEqual(sent, ['/setblock 1 64 2 oak_door[facing=east,half=lower]', '/setblock 1 65 2 oak_door[facing=east,half=upper]']);
    // Still out of sight once set, so the other half can't be verified: unseen, not unloaded.
    assert.equal(door.status, 'failed', door.text);
    assert.equal(door.code, 'unseen');
});
