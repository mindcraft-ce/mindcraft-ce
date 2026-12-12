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
