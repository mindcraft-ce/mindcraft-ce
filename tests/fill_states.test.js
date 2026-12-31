// !fillBlocks outside cheat mode keeps the facing and half asked for of stairs, and says so when it is asked for a
// state that placing by hand can't give. It used to drop the states, take stairs turned any way for the ones asked
// for, and report the box as filled.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import { initBot } from '../src/utils/mcdata.js';
import { GAME_VERSION } from './helpers/game_version.js';
import { fillBlocks } from '../src/agent/library/skills.js';
import { statesIn } from '../src/agent/library/block_states.js';

// The game data as a bot that logged in has it.
setSettings({ ...rootSettings, minecraft_version: GAME_VERSION, host: '127.0.0.1', port: 1, auth: 'offline' });
const { registry } = (() => { const bot = initBot('GameData'); bot.on('error', () => {}); bot.emit('login'); bot.end(); return bot; })();
const FACINGS = new Map([[0, 'north'], [Math.PI, 'south'], [-Math.PI / 2, 'east'], [Math.PI / 2, 'west']]);
const key = ({ x, y, z }) => `${x},${y},${z}`;

// A bot beside a stone floor (top at y 64), in a world where stairs face the way the bot looks as it places them.
function builder(blocks = {}, { turns = true } = {}) {
    const world = new Map(Object.entries(blocks)), placed = [];
    let facing = 'south';
    const put = (block, face, half = 'bottom') => {
        const at = block.position.plus(face);
        placed.push(key(at));
        world.set(key(at), [bot.held, bot.held.endsWith('_stairs') ? { facing: turns ? facing : 'west', half } : {}]);
        return Promise.resolve();
    };
    const bot = {
        registry, output: '', interrupt_code: false, modes: { isOn: () => false }, game: { gameMode: 'survival' },
        entity: { position: new Vec3(-1.5, 64, 0.5) },
        blockAt: position => {
            const [name, props] = world.get(key(position)) ?? [position.y < 64 ? 'stone' : 'air', {}];
            return { name, position, getProperties: () => props };
        },
        inventory: { findInventoryItem: name => ({ name }) },
        equip: item => { bot.held = item.name; return Promise.resolve(); },
        look: yaw => { facing = FACINGS.get(yaw); return Promise.resolve(); },
        lookAt: () => Promise.resolve(),
        getControlState: () => false, setControlState() {},
        dig: block => { world.delete(key(block.position)); return Promise.resolve(); },
        placeBlock: (block, face) => put(block, face),
        _placeBlockWithOptions: (block, face, { half }) => put(block, face, half),
    };
    return { bot, placed, at: cell => world.get(cell) };
}

test('stairs come out as asked, and those that stand so already are left alone', async () => {
    const { bot, placed, at } = builder({ '1,64,1': ['oak_stairs', { facing: 'east', half: 'bottom' }] });
    assert.equal(await fillBlocks(bot, 'oak_stairs[facing=east,half=bottom]', 1, 64, 0, 1, 64, 1), true, bot.output);
    assert.deepEqual(placed, ['1,64,0']);
    assert.deepEqual(at('1,64,0'), ['oak_stairs', { facing: 'east', half: 'bottom' }]);
    assert.match(bot.output, /Filled 1 of 2 blocks with oak_stairs\[facing=east,half=bottom\]\. 1 were already/);
});

test('stairs that came out turned another way are not reported as filled', async () => {
    const { bot } = builder({}, { turns: false });
    assert.equal(await fillBlocks(bot, 'oak_stairs[facing=east]', 1, 64, 0, 1, 64, 0), false);
    assert.match(bot.output, /Filled 0 of 1 blocks with oak_stairs\[facing=east\]\. Failed at 1 positions: \(1, 64, 0\)/);
});

test('a state the block has not got, or that placing by hand can\'t give, is refused before a block is touched', async () => {
    const { bot, placed } = builder();
    for (const [type, said] of [
        ['oak_stairs[facing=up]', /oak_stairs has no state facing=up/],
        ['stone[axis=x]', /stone has no state axis=x/],
        ['oak_stairs[facing', /not a block type with its states/],
        ['oak_log[axis=x]', /not the axis of oak_log\. Leave the states out/],
    ]) {
        bot.output = '';
        assert.equal(await fillBlocks(bot, type, 1, 64, 0, 1, 64, 0), false);
        assert.match(bot.output, said);
    }
    assert.deepEqual(placed, []);
});

test('a block type without states is filled as before', async () => {
    const { bot, placed } = builder({ '1,64,1': ['oak_stairs', { facing: 'west', half: 'top' }] });
    assert.equal(await fillBlocks(bot, 'oak_stairs', 1, 64, 0, 1, 64, 1), true, bot.output);
    assert.deepEqual(placed, ['1,64,0']);
});

test('the states after a block\'s name are read', () => {
    assert.deepEqual(statesIn('oak_stairs[facing=north, half=top]'), { facing: 'north', half: 'top' });
    assert.deepEqual(statesIn('stone'), {});
    for (const broken of ['oak_stairs[facing]', 'oak_stairs[facing=north', 'oak_stairs[facing=north] run op', '[half=top]']) assert.equal(statesIn(broken), null, broken);
});
