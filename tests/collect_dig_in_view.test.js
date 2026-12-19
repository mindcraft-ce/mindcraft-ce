// Collecting digs a block at a side the bot can see, and mineflayer picks the side. Square in front of a block
// it can answer "Block not in view" by a rounding error; a block the bot's own ray reaches is dug all the same.
import test from 'node:test';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import blockFactory from 'prismarine-block';
import Vec3 from 'vec3';
import { collectBlocks, digInView } from '../src/agent/library/mining.js';

const VERSION = '1.21.6';
const registry = minecraftData(VERSION);
const Block = blockFactory(VERSION);

function at(name, position) {
    const block = Block.fromStateId(registry.blocksByName[name].minStateId, 0);
    block.position = position;
    return block;
}

const NOT_IN_VIEW = () => new Error('Block not in view');
// A bot standing square to the north of the log, its eyes level with it: only the log's north side faces it.
const log = at('oak_log', new Vec3(2, 64, 0));
function standingBefore({ refuse = NOT_IN_VIEW, reaches = { position: log.position, face: 2 } } = {}) {
    const digs = [], rays = [];
    const bot = {
        entity: { position: new Vec3(2.5, 63, -0.61), eyeHeight: 1.62 },
        world: { raycast: (from, direction, range) => { rays.push({ from, direction, range }); return reaches; } },
        digTime: () => 750,
        dig: (block, forceLook, face) => {
            digs.push({ block, forceLook, face });
            return face === 'raycast' && refuse ? Promise.reject(refuse()) : Promise.resolve();
        },
    };
    return { bot, digs, rays };
}

test('a block mineflayer picks a side of is dug at that side, with no ray of the bot\'s own', async () => {
    const { bot, digs, rays } = standingBefore({ refuse: null });
    await digInView(bot, log);
    assert.deepEqual(digs.map(dig => dig.face), ['raycast']);
    assert.equal(rays.length, 0);
});

test('a block called not in view that the bot\'s ray reaches is dug at the side the ray came in by', async () => {
    const { bot, digs, rays } = standingBefore();
    await digInView(bot, log);
    assert.equal(digs.length, 2);
    assert.deepEqual(digs[1].face, { x: 0, y: 0, z: -1 }, 'the north side');
    assert.equal(digs[1].forceLook, true);
    // One ray, from the eyes at the middle of the block.
    assert.equal(rays.length, 1);
    assert.deepEqual([rays[0].from.x, rays[0].from.y, rays[0].from.z], [2.5, 64.62, -0.61]);
    const aim = rays[0].from.plus(rays[0].direction.scaled(rays[0].from.distanceTo(new Vec3(2.5, 64.5, 0.5))));
    assert.ok(aim.distanceTo(new Vec3(2.5, 64.5, 0.5)) < 1e-9, 'aimed at the middle of the block');
});

test('each side the ray can come in by is the side dug', async () => {
    const sides = [{ x: 0, y: -1, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 1 }, { x: -1, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }];
    for (const [face, side] of sides.entries()) {
        const { bot, digs } = standingBefore({ reaches: { position: log.position, face } });
        await digInView(bot, log);
        assert.deepEqual(digs[1].face, side, `side ${face}`);
    }
});

test('a block with something in the way of the ray stays not in view', async () => {
    for (const reaches of [{ position: new Vec3(2, 64, -1), face: 2 }, null, { position: log.position, face: undefined }]) {
        const { bot, digs } = standingBefore({ reaches });
        await assert.rejects(digInView(bot, log), /Block not in view/);
        assert.equal(digs.length, 1, 'nothing is dug');
    }
});

test('a dig that fails some other way fails as it did', async () => {
    const { bot, digs, rays } = standingBefore({ refuse: () => new Error('Digging aborted') });
    await assert.rejects(digInView(bot, log), /Digging aborted/);
    assert.equal(digs.length, 1);
    assert.equal(rays.length, 0);
});

test('collecting takes the log in front of the bot though mineflayer calls it not in view', async () => {
    let broken = false;
    const { bot, digs } = standingBefore();
    const dig = bot.dig;
    Object.assign(bot, {
        registry, version: VERSION, game: { gameMode: 'survival' }, inventory: { items: () => [] },
        on() {}, off() {}, emit() {},
        pathfinder: { movements: null, setMovements() {}, goto: () => Promise.resolve(), setGoal() {} },
        tool: { equipForBlock: async () => {} },
        digTime: () => 0,
        blockAt: () => (broken ? at('air', log.position) : log),
        dig: async (...args) => { await dig(...args); broken = true; },
    });
    const result = await collectBlocks(bot, 'oak_log', 1, { find: predicate => (broken ? [] : [log]).filter(predicate), pickup: async () => {} });
    assert.equal(result.broken, 1, result.text);
    assert.equal(digs.length, 2);
});
