// Installing fair play on an agent: the spawn-time wiring of perception and the world.js provider, on a
// small world built by hand. A diamond inside a lump of stone and one standing in the open; a cow behind a
// wall and one in view; a player behind the wall.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { initModes } from '../../src/agent/modes.js';
import * as world from '../../src/agent/library/world.js';
import { installFairPlay } from '../../src/agent/fairplay/install.js';
import { withSearchHint, SEARCH_HINT_NO_MEMORY } from '../../src/agent/fairplay/commands.js';
import { readByModel } from '../../src/agent/turn/result.js';
import { fixtureWorld, stubBot, NO_BUDGETS } from '../helpers/fixture_world.js';

const STRICT = { fair_play: 'strict', host: 'localhost', port: 1 };
const at = (x, y, z) => new Vec3(x, y, z);
const mob = (id, name, x, y, z) => ({ id, type: 'animal', name, position: at(x, y, z), height: 1.4 });

function scene() {
    const land = fixtureWorld({ min: [-24, -4, -24], max: [24, 24, 24] });
    land.fill('stone', [-24, 0, -24], [24, 0, 24]); // floor
    land.fill('stone', [4, 1, -2], [8, 5, 2]);      // a lump of stone, east
    land.set('diamond_ore', 6, 3, 0);                // a diamond inside it
    land.set('diamond_ore', -6, 1, 0);               // a diamond in the open, west
    land.fill('stone', [-3, 1, -7], [3, 6, -7]);     // a wall, north
    const hidden = mob(7, 'cow', 0.5, 1, -9.5), inView = mob(8, 'cow', -9.5, 1, -4.5);
    const player = { id: 9, type: 'player', username: 'Sam', name: 'player', position: at(1.5, 1, -9.5), height: 1.8, eyeHeight: 1.62 };
    const bot = stubBot(land, { entities: [hidden, inView, player] });
    bot.game = { gameMode: 'survival', dimension: 'overworld' };
    // mineflayer's own nearestEntity, which the stand-in bot lacks.
    bot.nearestEntity = (match = () => true) => Object.values(bot.entities)
        .filter(entity => entity !== bot.entity && match(entity))
        .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0] ?? null;
    return { land, bot, hidden, inView, player };
}

// The parts of a CE agent fair play touches. Its action runner records the label; a label starting
// "search:" comes back empty-handed.
function fairAgent(bot, config = STRICT) {
    const agent = {
        name: 'Fairy', bot, openChat: () => {},
        prompter: { profile: {}, getInitModes: () => ({}) },
        actions: { runAction: (label) => Promise.resolve(label.startsWith('search:')
            ? { success: false, text: 'Could not find any sand in 64 blocks.', message: 'Could not find any sand in 64 blocks.' }
            : { success: true, message: 'done' }) },
    };
    initModes(agent);
    const handle = installFairPlay(agent, { config, perceptionOptions: { ...NO_BUDGETS } });
    return { agent, handle };
}

const diamonds = bot => world.getNearestBlocksWhere(bot, block => block.name === 'diamond_ore', 32, 10)
    .map(block => [block.position.x, block.position.y, block.position.z]);
const cows = bot => world.getNearbyEntities(bot, 32).filter(entity => entity.name === 'cow').map(entity => entity.id);


test('installing with fair_play off changes nothing', () => {
    const { bot, hidden } = scene();
    const { agent, handle } = fairAgent(bot, {});
    assert.equal(handle, null);
    assert.equal(agent.fairPlay, undefined);
    assert.deepEqual(diamonds(bot), [[6, 3, 0], [-6, 1, 0]], 'the ore inside the stone is found, as stock Mindcraft finds it');
    assert.deepEqual(cows(bot).sort(), [7, 8]);
    assert.equal(world.getNearestEntityWhere(bot, entity => entity.name === 'cow', 32), hidden, 'the nearer cow is the one behind the wall');
});

test('installing fair play on a spawned bot makes world.js fair: the ore in view, not the ore inside the stone', () => {
    const { bot } = scene();
    const { agent, handle } = fairAgent(bot);
    assert.ok(handle.perception);
    assert.equal(agent.fairPlay, handle);
    assert.equal(handle.policy.mode, 'strict');
    assert.deepEqual(diamonds(bot), [[-6, 1, 0]]);
    bot.emit('end');
});

test('ore comes into the search when digging uncovers it', () => {
    const { land, bot } = scene();
    fairAgent(bot);
    land.fill('air', [4, 3, 0], [5, 3, 0]); // a tunnel into the lump, up to the diamond
    bot.emit('blockUpdate');
    assert.deepEqual(diamonds(bot), [[-6, 1, 0], [6, 3, 0]]);
    bot.emit('end');
});

test('a mob behind a wall is not listed, nor picked as the nearest', () => {
    const { bot, inView } = scene();
    fairAgent(bot);
    assert.deepEqual(cows(bot), [8]);
    assert.equal(world.getNearestEntityWhere(bot, entity => entity.name === 'cow', 32), inView);
    assert.equal(world.getNearestEntityWhere(bot, entity => entity.id === 7, 32), null);
    bot.emit('end');
});

test('the bot itself is still listed, and a standing player behind the wall by their name tag', () => {
    const { bot, player } = scene();
    fairAgent(bot);
    assert.ok(world.getNearbyEntities(bot, 32).includes(bot.entity), 'as the raw list has it');
    assert.deepEqual(world.getNearbyPlayers(bot, 32), [player]);
    assert.equal(world.getPlayerEntity(bot, 'Sam'), player);
    bot.emit('end');
});

test('a custom switch lets its own category through walls and nothing else', () => {
    const { bot } = scene();
    fairAgent(bot, { fair_play: 'custom', fair_play_custom: { ores_through_walls: true } });
    assert.deepEqual(diamonds(bot), [[6, 3, 0], [-6, 1, 0]], 'ores are found through stone');
    assert.deepEqual(cows(bot), [8], 'mobs still only in view');
    bot.emit('end');
});

test('nothing is remembered: a chest that goes out of view is not known', () => {
    const { land, bot } = scene();
    land.set('chest', -6, 1, 4);
    const { handle } = fairAgent(bot);
    const chest = at(-6, 1, 4);
    assert.equal(handle.perception.blockAt(chest)?.name, 'chest', 'in view');
    land.fill('stone', [-8, 1, 3], [-4, 4, 3]); // a wall between the bot and the chest
    bot.emit('blockUpdate');
    assert.equal(handle.perception.blockAt(chest), null, 'out of view, it is not remembered');
    assert.deepEqual(world.getNearestBlocksWhere(bot, block => block.name === 'chest', 32, 1), []);
    bot.emit('end');
});

test('a bot that was not put under fair play keeps the raw searches', () => {
    const first = scene(), second = scene();
    fairAgent(first.bot);
    assert.deepEqual(diamonds(first.bot), [[-6, 1, 0]]);
    assert.deepEqual(diamonds(second.bot), [[6, 3, 0], [-6, 1, 0]]);
    assert.deepEqual(cows(second.bot).sort(), [7, 8]);
    first.bot.emit('end');
});

test('an empty-handed search is explained once: not found means not seen', async () => {
    const { bot } = scene();
    const { agent } = fairAgent(bot);
    const found = await agent.actions.runAction('action:collectBlocks', async () => {});
    assert.equal(readByModel(agent, found.message), 'done', 'ordinary results are left alone');
    const empty = await agent.actions.runAction('search:sand', async () => {});
    assert.equal(empty.message, 'Could not find any sand in 64 blocks.', 'the action\'s own result is left as it is');
    assert.equal(readByModel(agent, empty.message), 'Could not find any sand in 64 blocks.' + SEARCH_HINT_NO_MEMORY,
        'the sentence is added where the model reads the result');
    assert.equal(readByModel(agent, empty).text, 'Could not find any sand in 64 blocks.' + SEARCH_HINT_NO_MEMORY, 'a tool\'s result gets it too');
    assert.equal(withSearchHint({ text: 'There is no furnace nearby and you have no furnace.' }).text.endsWith(SEARCH_HINT_NO_MEMORY), true);
    assert.equal(withSearchHint({ text: 'Collected 3 oak_log.' }).text, 'Collected 3 oak_log.');
    // Not a search of the world: what a chest holds, room beside the bot, a block it just placed.
    for (const text of ['Could not find any iron_ingot in the chest.', 'Could not find a free space to place a furnace for iron_ingot.',
        'Could not find the crafting table placed for stick.', 'Could not find the far shore within range. Face the water and try again.'])
        assert.equal(withSearchHint({ text }).text, text, text);
    assert.equal(withSearchHint({ text: 'Opened the chest.\nCould not find any iron_ingot in the chest.\nCould not find a door to use.' }).text
        .endsWith(SEARCH_HINT_NO_MEMORY), true, 'a search among the lines still gets it');
    const once = withSearchHint(withSearchHint({ text: 'Could not find a chest nearby.' }));
    assert.equal(once.text.split(SEARCH_HINT_NO_MEMORY).length, 2, 'the sentence is not added twice');
    bot.emit('end');
});

test('a new dimension gets its own perception on respawn, and the old one lets go of the bot', () => {
    const { bot } = scene();
    const { handle } = fairAgent(bot);
    const first = handle.perception;
    bot.emit('spawn');
    assert.equal(handle.perception, first, 'a respawn in the same dimension keeps it');
    bot.game.dimension = 'the_nether';
    bot.emit('spawn');
    assert.notEqual(handle.perception, first);
    bot.emit('end');
    assert.deepEqual(['blockUpdate', 'chunkColumnLoad', 'chunkColumnUnload'].map(event => bot.listenerCount(event)), [0, 0, 0],
        'once the bot leaves, no perception listens to it');
});
