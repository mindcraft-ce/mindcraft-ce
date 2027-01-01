// A bed takes two cells: its foot goes where it is placed, and its head in the next cell, the way the bot looks as it
// places it. So placeBlock looks for a way with room for the head, and says where both halves are. With no such way it
// places nothing and says what is in the way.
import test from 'node:test';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import { placeBlock } from '../src/agent/library/skills.js';
import { bestWay, waysToLie } from '../src/agent/library/bed_room.js';
import { pathfinderBot } from './helpers/pathfinder_bot.js';

const WAYS = { south: [0, 1], west: [-1, 0], north: [0, -1], east: [1, 0] };
const FOOT = new Vec3(0, 70, 0);

// A bot on a stone plain at y 70 with a bed in its bag and `walls` standing on it, as [x, z], and a server that puts the
// bed down as the game does: with its head the way the bot looks, and not at all where the head has no room.
function botWithBed(t, { walls = [], at = new Vec3(2.5, 70, 0.5) }) {
    const bot = pathfinderBot({
        blocks: (x, y, z) => (y <= 69 || (y <= 71 && walls.some(([wx, wz]) => wx === x && wz === z)) ? 'stone' : 'air'),
        position: at, items: [{ name: 'white_bed', count: 1 }],
    });
    const placed = [];
    const place = (block, face) => {
        const quarter = ((Math.round(-bot.entity.yaw / (Math.PI / 2)) % 4) + 4) % 4, facing = ['north', 'east', 'south', 'west'][quarter];
        const foot = block.position.plus(face), head = foot.offset(WAYS[facing][0], 0, WAYS[facing][1]);
        if (bot.blockAt(head).name !== 'air') return Promise.reject(new Error('the server said no'));
        placed.push({ foot, head });
        return Promise.resolve();
    };
    Object.assign(bot, {
        output: '', modes: { isOn: () => false }, waitForTicks: async () => {}, placeBlock: place, _placeBlockWithOptions: place,
    });
    bot.inventory.findInventoryItem = name => bot.inventory.items().find(item => item.name === name) ?? null;
    let running = true;
    t.after(() => { running = false; bot.end(); });
    void (async () => { while (running) { await bot.tick(); await new Promise(resolve => setTimeout(resolve, 1)); } })();
    return { bot, placed };
}
const cells = spots => spots.map(({ foot, head }) => [foot, head].map(({ x, y, z }) => [x, y, z]));

test('a bed goes the way there is room for its head, and the answer says where both halves are', async t => {
    // The bot stands east of the spot, so as it stands the head would go west, into the wall.
    const { bot, placed } = botWithBed(t, { walls: [[-1, 0], [0, 1]] });
    assert.equal(await placeBlock(bot, 'white_bed', 0, 70, 0), true, bot.output);
    assert.deepEqual(cells(placed), [[[0, 70, 0], [0, 70, -1]]]);
    assert.ok(bot.output.includes('Placed white_bed at (0, 70, 0). That is its foot, and its head is at (0, 70, -1).'), bot.output);
});

test('with room every way, the head goes away from the bot', async t => {
    const { bot, placed } = botWithBed(t, {});
    assert.equal(await placeBlock(bot, 'white_bed', 0, 70, 0), true, bot.output);
    assert.deepEqual(cells(placed), [[[0, 70, 0], [-1, 70, 0]]]);
});

test('asked for facing a way with no room for the head, it places nothing and says what is there', async t => {
    const { bot, placed } = botWithBed(t, { walls: [[-1, 0]] });
    assert.equal(await placeBlock(bot, 'white_bed', 0, 70, 0, 'bottom', false, { facing: 'west' }), false);
    assert.match(bot.output, /Cannot place white_bed at \(0, 70, 0\): a bed takes two cells, and there is no room for its head\. In the way: stone at \(-1, 70, 0\)\./);
    assert.deepEqual(placed, []);
});

test('with no room any way it places nothing', async t => {
    const { bot, placed } = botWithBed(t, { walls: [[-1, 0], [0, 1], [0, -1], [1, 0]], at: new Vec3(3.5, 70, 0.5) });
    assert.equal(await placeBlock(bot, 'white_bed', 0, 70, 0), false);
    assert.match(bot.output, /no room for its head/);
    assert.equal(bot.output.match(/stone at/g).length, 4);
    assert.deepEqual(placed, []);
});

test('the way chosen can be slept in, has ground under the head, and points away from the bot', () => {
    const named = { '1,70,0': 'leaf_litter', '0,70,1': 'oak_planks', '0,70,-1': 'poppy', '-1,70,0': 'air' };
    const blockAt = ({ x, y, z }) => {
        const name = named[`${x},${y},${z}`] ?? (y < 70 && x < 1 ? 'stone' : 'air');
        return { name, boundingBox: ['stone', 'oak_planks'].includes(name) ? 'block' : 'empty' };
    };
    const best = (look = blockAt) => bestWay(waysToLie(FOOT, look), FOOT, new Vec3(-2.5, 70, 0.5))?.facing;
    assert.deepEqual(Object.fromEntries(waysToLie(FOOT, blockAt).map(({ facing, inTheWay }) => [facing, inTheWay])), { south: 'oak_planks', north: 'poppy', east: null, west: null });
    assert.equal(best(), 'west', 'nothing stands under the head to the east');
    named['1,69,0'] = 'stone';
    assert.equal(best(), 'east', 'away from the bot');
    named['1,71,0'] = 'stone';
    assert.equal(best(), 'west', 'a block is right over the head to the east');
    named['1,71,0'] = 'air';
    const dark = cell => (cell.x === 1 && cell.y === 70 ? null : blockAt(cell));
    assert.equal(best(dark), 'west', 'a cell it has not seen comes last');
    named['-1,70,0'] = 'stone';
    assert.equal(best(dark), 'east', 'and is tried when there is no other');
    named['1,70,0'] = 'stone';
    assert.equal(best(), undefined);
});

test('the head takes the place of what the game lets a block take, and of nothing else', () => {
    const { blocksByName } = minecraftData('26.1.2');
    const gives = Object.keys(blocksByName).filter(name => !waysToLie(FOOT, () => ({ name, boundingBox: 'empty' }))[0].inTheWay);
    // The game's tag `replaceable`, less lava, fire and what no world has lying about.
    assert.deepEqual(gives.sort(), ['air', 'bubble_column', 'bush', 'cave_air', 'crimson_roots', 'dead_bush', 'fern', 'glow_lichen', 'hanging_roots', 'large_fern', 'leaf_litter',
        'nether_sprouts', 'resin_clump', 'seagrass', 'short_dry_grass', 'short_grass', 'snow', 'tall_dry_grass', 'tall_grass', 'tall_seagrass', 'vine', 'void_air', 'warped_roots', 'water']);
});
