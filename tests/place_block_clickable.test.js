// placeBlock puts a block down by clicking a side of a block next to the spot. Clicking a chest, a crafting
// table, a door or a bed uses it instead: the chest opens and nothing is placed. A player sneaks to build
// against such a block, and so does the bot, for that click only, leaving the sneak as it found it. A plain
// block next to the spot is built off before one that acts when clicked. A torch can't hang under a
// ceiling, so it is never built off the block above.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { placeBlock } from '../src/agent/library/skills.js';
import { actsWhenClicked } from '../src/utils/mcdata.js';

// A bot two blocks from `dest`, holding `item`, with `around` naming the blocks next to dest by offset.
function builder(dest, item, around, { sneaking = false, placeError = null } = {}) {
    const controls = { sneak: sneaking };
    const clicks = [];
    const neighbor = position => Object.entries(around)
        .find(([offset]) => dest.plus(new Vec3(...offset.split(',').map(Number))).equals(position))?.[1];
    const bot = {
        output: '', modes: { isOn: () => false }, game: { gameMode: 'survival' },
        entity: { position: dest.offset(2.5, 0, 0.5) },
        blockAt: position => ({ name: neighbor(position) ?? 'air', position }),
        inventory: { findInventoryItem: () => ({ name: item, type: 1 }) },
        equip: () => Promise.resolve(), lookAt: () => Promise.resolve(),
        getControlState: name => Boolean(controls[name]),
        setControlState: (name, value) => { controls[name] = value; },
        placeBlock: async (block, face) => {
            clicks.push({ on: block.name, face: face.toArray(), sneaking: controls.sneak });
            if (placeError) throw new Error(placeError);
        },
    };
    return { bot, clicks, controls };
}

const dest = new Vec3(1, 64, 2);

test('a block built off a chest is placed sneaking, and the sneak is let go after', async () => {
    const { bot, clicks, controls } = builder(dest, 'cobblestone', { '0,-1,0': 'chest' });
    assert.equal(await placeBlock(bot, 'cobblestone', dest.x, dest.y, dest.z), true);
    assert.deepEqual(clicks, [{ on: 'chest', face: [0, 1, 0], sneaking: true }]);
    assert.equal(controls.sneak, false);
});

test('a bot already sneaking stays sneaking after building off a crafting table', async () => {
    const { bot, clicks, controls } = builder(dest, 'cobblestone', { '0,-1,0': 'crafting_table' }, { sneaking: true });
    assert.equal(await placeBlock(bot, 'cobblestone', dest.x, dest.y, dest.z), true);
    assert.equal(clicks[0].sneaking, true);
    assert.equal(controls.sneak, true);
});

test('a block built off stone is placed without sneaking', async () => {
    const { bot, clicks, controls } = builder(dest, 'cobblestone', { '0,-1,0': 'stone' });
    assert.equal(await placeBlock(bot, 'cobblestone', dest.x, dest.y, dest.z), true);
    assert.deepEqual(clicks, [{ on: 'stone', face: [0, 1, 0], sneaking: false }]);
    assert.equal(controls.sneak, false);
});

test('a preferred clickable face wins over a plain fallback face', async () => {
    const { bot, clicks } = builder(dest, 'cobblestone', { '0,-1,0': 'chest', '1,0,0': 'stone' });
    assert.equal(await placeBlock(bot, 'cobblestone', dest.x, dest.y, dest.z), true);
    assert.deepEqual(clicks, [{ on: 'chest', face: [0, 1, 0], sneaking: true }]);
});

test('a plain side wins over a clickable side within the requested group', async () => {
    const { bot, clicks } = builder(dest, 'cobblestone', { '0,0,-1': 'chest', '1,0,0': 'stone' });
    assert.equal(await placeBlock(bot, 'cobblestone', dest.x, dest.y, dest.z, 'side'), true);
    assert.deepEqual(clicks, [{ on: 'stone', face: [-1, 0, 0], sneaking: false }]);
});

test('with only a chest and a door to build off, the preferred one of them is used', async () => {
    const { bot, clicks } = builder(dest, 'cobblestone', { '0,-1,0': 'chest', '1,0,0': 'oak_door' });
    assert.equal(await placeBlock(bot, 'cobblestone', dest.x, dest.y, dest.z), true);
    assert.deepEqual(clicks, [{ on: 'chest', face: [0, 1, 0], sneaking: true }]);
});

test('a placement off a bed that fails still lets the sneak go', async () => {
    const { bot, controls } = builder(dest, 'cobblestone', { '0,-1,0': 'red_bed' }, { placeError: 'the server said no' });
    assert.equal(await placeBlock(bot, 'cobblestone', dest.x, dest.y, dest.z), false);
    assert.equal(controls.sneak, false);
});

test('a torch is not hung under a ceiling', async () => {
    const { bot, clicks } = builder(dest, 'torch', { '0,1,0': 'stone' });
    assert.equal(await placeBlock(bot, 'torch', dest.x, dest.y, dest.z), false);
    assert.match(bot.output, /nothing to place on/);
    assert.deepEqual(clicks, []);
});

test('a torch with a ceiling and a wall goes on the wall', async () => {
    const { bot, clicks } = builder(dest, 'torch', { '0,1,0': 'stone', '0,0,-1': 'stone' });
    assert.equal(await placeBlock(bot, 'torch', dest.x, dest.y, dest.z), true);
    assert.deepEqual(clicks.map(c => c.face), [[0, 0, 1]]);
});

test('the blocks that act when clicked are named exactly', () => {
    for (const name of ['chest', 'barrel', 'crafting_table', 'furnace', 'oak_door', 'spruce_trapdoor', 'birch_fence_gate',
        'red_bed', 'shulker_box', 'blue_shulker_box', 'anvil', 'stone_button', 'lever', 'oak_sign', 'note_block', 'crafter'])
        assert.equal(actsWhenClicked(name), true, name);
    for (const name of ['stone', 'oak_planks', 'iron_door', 'iron_trapdoor', 'bedrock', 'chest_minecart', 'oak_table',
        'tables', 'crafting', 'dirt', 'glass'])
        assert.equal(actsWhenClicked(name), false, name);
});
