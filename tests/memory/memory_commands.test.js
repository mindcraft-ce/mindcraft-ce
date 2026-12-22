// What the model can ask of world memory (!recall, !places, !namePlace), change notes on action results, and
// turning the whole thing on with the `world_memory` setting, with fair play on or off.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Vec3 from 'vec3';
import { fixtureWorld, stubBot, NO_BUDGETS } from '../helpers/fixture_world.js';
import { initModes } from '../../src/agent/modes.js';
import { getCommand, getCommandDocs, getCommands, isCommandHidden } from '../../src/agent/commands/index.js';
import { topographyList } from '../../src/agent/commands/topography.js';
import { worldQueries } from '../../src/agent/library/world_queries.js';
import { fairPlay, installFairPlay } from '../../src/agent/fairplay/install.js';
import { SEARCH_HINT } from '../../src/agent/fairplay/commands.js';
import { runTogether } from '../../src/agent/framework/index.js';
import { MODULES } from '../../src/agent/modules.js';
import { openMemory } from '../../src/agent/memory/store.js';
import { scopeDir } from '../../src/agent/scope/files.js';
import { installWorldMemory, worldMemory } from '../../src/agent/memory/install.js';
import { kernelFor, kernelOf } from '../../src/agent/framework/index.js';
import { readByModel } from '../../src/agent/turn/result.js';
import { memoryList, namePlace, placesText, recallText, withNotes } from '../../src/agent/memory/commands.js';
import { recorderOf, storeOf } from '../../src/agent/memory/handle.js';

// The handle's public keys: its parts, and the questions code outside memory asks (docs/world-memory.md).
const HANDLE_KEYS = ['perception', 'scope', 'rules', 'withNotes', 'save',
    'isOpen', 'dir', 'blockAt', 'seenOpen', 'tagOf', 'nearestBlocks', 'lookedAt', 'hasCells', 'eachCell',
    'contentsAt', 'thingsWithin', 'findItem', 'fieldsNear', 'viewTakenIn'];

const SCOPE = 'local:55916/w1/overworld';
const HERE = { x: 0.5, y: 64, z: 0.5 };

function clock(start = 1_000_000) {
    let t = start;
    const now = () => t;
    now.advance = ms => { t += ms; };
    return now;
}

/** A memory filled by hand: a base with chests to the east, sand to the north, cows, wheat and a trail. */
function filled() {
    const now = clock();
    const memory = openMemory({ baseDir: mkdtempSync(path.join(tmpdir(), 'recall-')), scope: SCOPE, now });
    for (let x = 0; x <= 20; x += 0.25) { now.advance(50); memory.trail.visit({ x: x + 0.5, y: 64, z: 0.5 }); }
    const crumb = memory.trail.current;
    for (const [pos, name] of [[[20, 64, 2], 'chest'], [[22, 64, 2], 'chest'], [[21, 64, 4], 'furnace'], [[20, 64, 5], 'red_bed'], [[24, 64, 3], 'oak_door']]) {
        const { thing } = memory.things.see({ x: pos[0], y: pos[1], z: pos[2] }, name, { from: crumb });
        memory.places.noteThing(thing);
        memory.cells.write(...pos, name);
    }
    memory.things.setContents({ x: 20, y: 64, z: 2 }, [{ name: 'iron_ingot', count: 30 }, { name: 'bread', count: 4 }]);
    memory.things.see({ x: 3, y: 12, z: -40 }, 'diamond_ore');
    for (let x = 0; x < 6; x++) memory.cells.write(x, 63, -30, 'sand');
    memory.cells.markLooked(0, 3, -2, null);
    memory.things.setHerds(2, 4, 0, [{ kind: 'cow', count: 4, x: 40, y: 64, z: 3 }]);
    memory.things.setField(1, 4, 1, 'wheat', { count: 12, ripe: 5, min: { x: 16, y: 64, z: 16 }, max: { x: 19, y: 64, z: 18 } });
    now.advance(600_000);
    return { memory, now };
}

test('!recall answers for a block, a thing, a kind, an item, an animal, a crop, a place and changes', () => {
    const { memory, now } = filled();
    const recall = what => recallText(memory, HERE, what, { now });

    const sand = recall('sand').split('\n');
    assert.equal(sand[0], 'REMEMBERED sand (nearest first)');
    assert.match(sand[1], /^- at 0, 63, -30: 30 blocks north, seen 10 minutes ago$/);
    assert.equal(sand.at(-1), '- and more farther away');

    const chest = recall('chest').split('\n');
    assert.match(chest[1], /^- at 20, 64, 2: 20 blocks east, seen 10 minutes ago, about \d+ seconds on foot by a way you know; inside 10 minutes ago: iron_ingot 30, bread 4$/);
    assert.equal(chest.length, 3);

    assert.match(recall('containers'), /- chest at 20, 64, 2.*\n- furnace at 21, 64, 4.*\n- chest at 22, 64, 2/);
    assert.match(recall('doors'), /- oak_door at 24, 64, 3/);

    const iron = recall('iron');
    assert.match(iron, /^IN CONTAINERS YOU LOOKED INTO\n- chest at 20, 64, 2: iron_ingot 30 \(looked 10 minutes ago\), 20 blocks east, about \d+ seconds on foot/);
    assert.match(recall('diamond_ore'), /- at 3, 12, -40: \d+ blocks north/);
    assert.match(recall('cow'), /^ANIMALS YOU REMEMBER\n- cow x4 near 40, 64, 3: 40 blocks east, seen 10 minutes ago/);
    assert.match(recall('wheat'), /FIELDS YOU REMEMBER\n- wheat x12 \(5 ripe when last seen\) near 18, 64, 17/);
    assert.match(recall('unobtainium'), /^You don't remember any "unobtainium"\./);
    assert.equal(recall('changes'), 'You have not noticed any place changing.');

    memory.places.name(1, 'the base');
    assert.match(recall('The Base'), /^PLACE\n- "the base" near 22, 64, 4: chest 2, furnace 1, oak_door 1, red_bed 1 \(2\d blocks east\), about \d+ seconds on foot by a way you know$/);

    memory.changes.see({ x: 20, y: 64, z: 2, before: 'chest', after: 'air', place: 1, lookedBefore: true });
    now.advance(2000);
    memory.changes.settle();
    assert.equal(recall('changes'), 'CHANGES YOU NOTICED (newest first)\n- just now: Noticed at the base: Gone: chest 1.');
});

test('!places lists what is where, and !namePlace names the place the bot stands in', () => {
    const { memory } = filled();
    assert.equal(placesText(memory, HERE), 'PLACES YOU KNOW (nearest first)\n- an unnamed site near 22, 64, 4: chest 2, furnace 1, oak_door 1, red_bed 1 (22 blocks east)');
    assert.equal(namePlace(memory, { x: 21.5, y: 64, z: 3.5 }, ' home '), 'This place is now called "home".');
    // Named where the bot stood, the place is told from that spot.
    assert.match(placesText(memory, { x: 21.5, y: 64, z: 3.5 }), /- "home" near 21, 64, 3: .* \(you are here\)$/);
    assert.equal(namePlace(memory, { x: -200.5, y: 70, z: 9.5 }, 'lookout'), 'There is no known site here, so this spot is saved as "lookout".');
    assert.match(placesText(memory, HERE), /- "lookout" near -201, 70, 9: nothing remembered there \(\d+ blocks west\)$/);

    // A name already given nearby is not taken over: the new name is a spot of its own beside it.
    assert.equal(namePlace(memory, { x: -197.5, y: 70, z: 9.5 }, 'mine'),
        'Saved this spot as "mine". "lookout" nearby keeps its name.');
    assert.equal(memory.places.byName('lookout').spot.x, -200.5, 'the doorstep is still "lookout"');
    assert.equal(memory.places.byName('mine').spot.x, -197.5);
    assert.equal(namePlace(memory, { x: 22.5, y: 64, z: 4.5 }, 'kitchen'), 'Saved this spot as "kitchen". "home" nearby keeps its name.');
    assert.equal(memory.places.byName('home').kind, 'found', 'a named site keeps its name too');

    const empty = openMemory({ baseDir: mkdtempSync(path.join(tmpdir(), 'recall-')), scope: SCOPE });
    assert.match(placesText(empty, HERE), /^You don't know of any places yet\./);
});

test('a change note is added to an action result once, and never when there is none', () => {
    const { memory, now } = filled();
    const result = { success: true, text: 'You have reached the base.', message: 'You have reached the base.' };
    assert.equal(withNotes(result, memory), result, 'nothing noticed: the result is untouched');
    memory.changes.see({ x: 20, y: 64, z: 2, before: 'chest', after: 'air', place: 1, lookedBefore: true });
    now.advance(2000);
    memory.changes.settle();
    assert.equal(withNotes(result, memory).text, 'You have reached the base.\nNoticed at a site near 20, 64, 2: Gone: chest 1.');
    assert.equal(withNotes(result, memory), result, 'each note is passed on once');
    assert.equal(withNotes(result, null), result);
    assert.equal(withNotes('plain text', memory), 'plain text');
    // A command's result is its words alone, and they get the note the same way.
    const noticed = { changes: { fresh: () => [{ text: 'Noticed at a site near 20, 64, 2: Gone: chest 1.' }] } };
    assert.equal(withNotes('You have reached the base.', noticed), 'You have reached the base.\nNoticed at a site near 20, 64, 2: Gone: chest 1.');
    assert.equal(withNotes('', noticed), 'Noticed at a site near 20, 64, 2: Gone: chest 1.', 'a result with no words still carries the note');
});

/** A bot standing on a stone floor beside a chest, with a wall between it and some sand, and an agent round it. */
function standing(name, { worldIdentity, gameMode = 'survival', runAction = async () => ({ success: true, text: 'done', message: 'done' }) }) {
    const w = fixtureWorld({ min: [-16, -4, -16], max: [16, 16, 16] });
    w.fill('stone', [-16, 0, -16], [16, 0, 16]);
    w.set('chest', 3, 1, 3);
    w.set('chest', -3, 1, -3);                       // behind the bot
    w.fill('stone', [5, 1, -3], [5, 3, 3]);
    w.set('sand', 8, 1, 0);                          // behind the wall
    const bot = stubBot(w);
    bot._client = new EventEmitter();
    bot.game = { gameMode, dimension: 'overworld', minY: -64, height: 384 };
    bot.worldIdentity = worldIdentity;
    bot.chat = () => {};
    bot.entity.onGround = true;
    const agent = { name, bot, blocked_actions: [], openChat: () => {}, prompter: { profile: {}, getInitModes: () => ({}) }, actions: { runAction } };
    initModes(agent);
    return { agent, bot };
}

test('world_memory: true with fair play on: fair play sees with memory\'s eyes, per world, and it is saved', () => {
    let reply = 'done';
    const { agent, bot } = standing('Fairy', { worldIdentity: 'w1', runAction: async () => ({ success: true, text: reply, message: reply }) });
    const memoryDir = mkdtempSync(path.join(tmpdir(), 'fair-memory-'));
    // Seeing all around: the chests are on different sides of the bot.
    const config = { fair_play: 'custom', fair_play_custom: { fov_degrees: 360 }, world_memory: true, host: 'localhost', port: 1 };
    // As at a start: the agent's modules are set up before any is told of the world the bot is in.
    const [memory, fair] = runTogether(MODULES, agent, { config, memoryDir, perceptionOptions: { ...NO_BUDGETS } });
    try {
        assert.equal(memory.rules.fov_degrees, 360, 'memory records under fair play\'s rules');
        assert.equal(fair.perception, memory.perception, 'and fair play sees with memory\'s perception');
        assert.ok(storeOf(agent), 'world memory is open');
        assert.equal(storeOf(agent).scope, 'world:w1/overworld');
        recorderOf(agent).tick({ budgetMs: Infinity });
        assert.equal(storeOf(agent).cells.read(3, 1, 3), 'chest');
        assert.equal(storeOf(agent).cells.read(8, 1, 0), null, 'the sand behind the wall was not seen');

        // The model's commands answer from it.
        assert.ok(getCommands(agent).some(command => command.name === '!recall'), 'the agent has memory\'s commands');
        assert.match(getCommand('!recall', agent).perform(agent, 'chest'), /^REMEMBERED chest \(nearest first\)\n- at 3, 1, 3/);
        assert.match(getCommand('!recall', agent).perform(agent, 'sand'), /^You don't remember any "sand"/);
        assert.match(getCommand('!places', agent).perform(agent), /an unnamed site near 0, 1, 0: chest 2/);
        assert.equal(getCommand('!namePlace', agent).perform(agent, 'hut'), 'This place is now called "hut".');
        assert.match(getCommandDocs(agent), /!recall: Ask what you remember/, 'and the model is told of them');
        assert.equal(getCommand('!recall'), undefined, 'they are this agent\'s: an agent without memory has none');

        // A new dimension gets a memory of its own, and fair play its perception; the old one is saved on the way out.
        const before = fair.perception;
        bot.game.dimension = 'the_nether';
        bot.emit('spawn');
        assert.equal(storeOf(agent).scope, 'world:w1/the_nether');
        assert.equal(storeOf(agent).cells.read(3, 1, 3), null);
        assert.notEqual(fair.perception, before);
        assert.equal(fair.perception, memory.perception);
        assert.equal(existsSync(path.join(scopeDir(memoryDir, 'world:w1/overworld'), 'things.json')), true);
        assert.equal(openMemory({ baseDir: memoryDir, scope: 'world:w1/overworld' }).places.byName('hut').id, 1);
    } finally {
        bot.emit('end');
    }
});

test('a search in vain and a change noticed both reach the model, each on a line of its own', async () => {
    let reply = 'done';
    const { agent, bot } = standing('Notes', { worldIdentity: 'w3', runAction: async () => ({ success: false, text: reply, message: reply }) });
    const config = { fair_play: 'strict', world_memory: true, host: 'localhost', port: 1 };
    runTogether(MODULES, agent, { config, memoryDir: mkdtempSync(path.join(tmpdir(), 'notes-memory-')), perceptionOptions: { ...NO_BUDGETS } });
    try {
        // A note settled while the action ran (notes are worded and timed in memory_changes.test.js).
        const changes = storeOf(agent).changes;
        let waiting = [{ text: 'Noticed at a site near 3, 1, 3: Gone: chest 1.' }];
        changes.fresh = () => { const out = waiting; waiting = []; return out; };
        reply = 'Could not find any sand in 64 blocks.';
        // A mode acts first, and nobody reads its result: the note is not spent on it.
        assert.equal((await agent.actions.runAction('mode:torch_placing', async () => {})).message, reply, 'an action\'s own result is left as it is');
        const result = readByModel(agent, (await agent.actions.runAction('action:search', async () => {})).message);
        assert.deepEqual(result.split('\n'), ['Could not find any sand in 64 blocks.' + SEARCH_HINT, 'Noticed at a site near 3, 1, 3: Gone: chest 1.'],
            'the sentence that points at !recall follows the search, and the note has a line of its own');
        assert.equal(readByModel(agent, (await agent.actions.runAction('action:search', async () => {})).message).split('\n').length, 1, 'a note is told once');
    } finally {
        bot.emit('end');
    }
});

test('with fair play off, world_memory still records only what was in view, and brings nothing else of fair play', async () => {
    const { agent, bot } = standing('Plain', { worldIdentity: 'w2', gameMode: 'creative' });
    const memoryDir = mkdtempSync(path.join(tmpdir(), 'plain-memory-'));
    const config = { fair_play: 'off', world_memory: true, host: 'localhost', port: 1 };
    const handle = installWorldMemory(agent, { config, memoryDir, perceptionOptions: { ...NO_BUDGETS } });
    assert.equal(installFairPlay(agent, { config }), null, 'fair play is off');
    try {
        assert.equal(agent.worldMemory, handle);
        assert.equal(installWorldMemory(agent, { config, memoryDir }), handle, 'opened once');
        assert.equal(handle.rules.fov_degrees, 360, 'all round the bot');
        assert.equal(handle.rules.sight, 'rays', 'but never through a wall');
        recorderOf(agent).tick({ budgetMs: Infinity });
        assert.equal(storeOf(agent).cells.read(3, 1, 3), 'chest');
        assert.equal(storeOf(agent).cells.read(-3, 1, -3), 'chest');
        assert.equal(storeOf(agent).cells.read(8, 1, 0), null, 'the sand behind the wall was not seen');
        assert.match(getCommand('!recall', agent).perform(agent, 'chest'), /^REMEMBERED chest \(nearest first\)/);

        // Code outside memory asks the handle's questions, and finds no store or recorder to reach into.
        assert.deepEqual(Object.keys(handle).sort(), [...HANDLE_KEYS].sort(), 'the handle holds the documented keys and no others');
        assert.equal(handle.isOpen, true);
        assert.equal(handle.dir, storeOf(agent).dir);
        assert.equal(handle.blockAt(3, 1, 3), 'chest');
        assert.equal(handle.blockAt(8, 1, 0), null);
        assert.deepEqual(handle.nearestBlocks(['chest'], { x: 0, y: 1, z: 0 }, { limit: 2 }).map(hit => hit.name), ['chest', 'chest']);
        assert.equal(handle.thingsWithin({ x: 2, y: 0, z: 2 }, { x: 4, y: 2, z: 4 }).length, 1);
        assert.equal(handle.viewTakenIn, recorderOf(agent).viewTakenIn);

        // Nothing of fair play: world.js answers as the stock bot does.
        assert.equal(agent.fairPlay, undefined);
        assert.equal(worldQueries(bot).blockAt(bot, new Vec3(8, 1, 0))?.name, 'sand', 'world.js still sees the sand');
        assert.equal(readByModel(agent, (await agent.actions.runAction('action:test', async () => {})).message), 'done');
    } finally {
        bot.emit('end');
    }
});

test('every container the bot opens is recorded, in whichever world it is, and its openBlock is its own again after', async () => {
    const { agent, bot } = standing('Opens', { worldIdentity: 'w9' });
    const window = { inventoryStart: 27, containerItems: () => [{ name: 'bread', count: 5 }] };
    const openBlock = () => Promise.resolve(window);
    bot.openBlock = openBlock;
    const config = { fair_play: 'off', world_memory: true, host: 'localhost', port: 1 };
    const handle = installWorldMemory(agent, { config, memoryDir: mkdtempSync(path.join(tmpdir(), 'opens-memory-')), perceptionOptions: { ...NO_BUDGETS } });

    assert.equal(await bot.openBlock({ position: new Vec3(3, 1, 3) }), window, 'the caller gets its window');
    assert.deepEqual(handle.contentsAt(3, 1, 3).items, { bread: 5 });

    // Another dimension has a recorder of its own, and the same one observer tells it.
    bot.game.dimension = 'the_nether';
    bot.emit('spawn');
    assert.equal(handle.contentsAt(3, 1, 3), null, 'nothing is remembered of this world yet');
    await bot.openBlock({ position: new Vec3(3, 1, 3) });
    assert.deepEqual(handle.contentsAt(3, 1, 3).items, { bread: 5 });

    kernelOf(agent).dispose();
    assert.equal(bot.openBlock, openBlock, 'with memory taken off, the bot\'s method is as it was');
});

test('fair play set up after world memory has opened a world says so, and is not left half on', () => {
    const { agent } = standing('Late', { worldIdentity: 'w8' });
    const config = { fair_play: 'strict', world_memory: true, host: 'localhost', port: 1 };
    const kernel = kernelFor(agent);
    kernel.add(worldMemory, { config, memoryDir: mkdtempSync(path.join(tmpdir(), 'late-memory-')), perceptionOptions: { ...NO_BUDGETS } });
    assert.throws(() => kernel.add(fairPlay, { config }), /"fair_play".*set the two up together/s);
    assert.equal(agent.fairPlay, undefined);
    assert.equal(worldQueries(agent.bot).blockAt(agent.bot, new Vec3(8, 1, 0))?.name, 'sand', 'world.js reads as the stock bot does');
    kernel.dispose();
});

test('each is set up by itself, and the other is not brought along', () => {
    const config = { fair_play: 'strict', world_memory: true, host: 'localhost', port: 1 };
    const fairOnly = standing('FairOnly', { worldIdentity: 'w10' }).agent;
    assert.ok(installFairPlay(fairOnly, { config, perceptionOptions: { ...NO_BUDGETS } }));
    assert.equal(fairOnly.worldMemory, undefined, 'fair play set up by hand is fair play alone, whatever the settings say of memory');
    assert.ok(fairOnly.fairPlay.perception, 'and it sees with a perception of its own');
    // Memory added to a bot whose fair play already perceives this world is refused too, with both named.
    assert.throws(() => installWorldMemory(fairOnly, { config, memoryDir: mkdtempSync(path.join(tmpdir(), 'second-memory-')), perceptionOptions: { ...NO_BUDGETS } }),
        /"world_memory".*"fair_play" already does/s);
    assert.equal(fairOnly.worldMemory, undefined);
    kernelOf(fairOnly).dispose();

    const memoryOnly = standing('MemoryOnly', { worldIdentity: 'w11' }).agent;
    assert.ok(installWorldMemory(memoryOnly, { config, memoryDir: mkdtempSync(path.join(tmpdir(), 'only-memory-')), perceptionOptions: { ...NO_BUDGETS } }));
    assert.equal(memoryOnly.fairPlay, undefined);
    assert.equal(memoryOnly.worldMemory.rules.fov_degrees, 360, 'memory alone records under its own rules');
    kernelOf(memoryOnly).dispose();
});

test('what the bot saw since the last timed save is saved at the end, however the agent ends', async () => {
    // A lost connection ends the bot; a stop (cleanKill, a stop signal) ends the agent with no bot 'end' at all.
    // The agent waits for its modules' end before it lets the process go, and memory makes its last save there.
    const config = { fair_play: 'off', world_memory: true, host: 'localhost', port: 1 };
    const savedPlace = (memoryDir, name) => openMemory({ baseDir: memoryDir, scope: 'world:w5/overworld' }).places.byName(name);
    const endings = {
        'the agent\'s end': agent => kernelOf(agent).end({ deadlineMs: 1000 }),
        'the bot\'s end': agent => agent.bot.emit('end'),
    };

    for (const [ending, end] of Object.entries(endings)) {
        const { agent } = standing('Ends', { worldIdentity: 'w5' });
        const memoryDir = mkdtempSync(path.join(tmpdir(), 'exit-memory-'));
        installWorldMemory(agent, { config, memoryDir, saveEveryMs: 3_600_000, perceptionOptions: { ...NO_BUDGETS } });
        recorderOf(agent).tick({ budgetMs: Infinity });
        getCommand('!namePlace', agent).perform(agent, 'doorstep');
        assert.equal(savedPlace(memoryDir, 'doorstep'), null, 'nothing is on disk before the timer');

        const ended = end(agent);
        // The save is synchronous: it is whole by the time the end has been called. So it is made as well when
        // nothing can be waited for, in a process that is going by itself (an uncaught error).
        assert.equal(savedPlace(memoryDir, 'doorstep')?.name, 'doorstep', `saved at ${ending}`);
        await ended;
        assert.equal(openMemory({ baseDir: memoryDir, scope: 'world:w5/overworld' }).cells.read(3, 1, 3), 'chest');
        kernelOf(agent).dispose();
    }
});

test('memory hooks nothing on the process: the agent\'s one exit is what waits for the last save', () => {
    const { agent } = standing('NoHooks', { worldIdentity: 'w7' });
    const before = ['exit', 'SIGINT', 'SIGTERM'].map(event => process.listenerCount(event));
    installWorldMemory(agent, {
        config: { fair_play: 'off', world_memory: true, host: 'localhost', port: 1 },
        memoryDir: mkdtempSync(path.join(tmpdir(), 'no-hooks-memory-')), perceptionOptions: { ...NO_BUDGETS },
    });
    assert.deepEqual(['exit', 'SIGINT', 'SIGTERM'].map(event => process.listenerCount(event)), before);
    kernelOf(agent).dispose();
    assert.equal(agent.worldMemory, undefined, 'taken off the agent, memory leaves no handle on it');
});

test('world_memory left out or false opens nothing, and the agent has none of its commands', () => {
    const { agent, bot } = standing('Off', { worldIdentity: 'w4' });
    assert.equal(installWorldMemory(agent, { config: { host: 'localhost', port: 1 } }), null, 'off unless asked for');
    assert.equal(installWorldMemory(agent, { config: { world_memory: false, host: 'localhost', port: 1 } }), null);
    assert.equal(agent.worldMemory, undefined);
    for (const name of ['!recall', '!places', '!namePlace']) assert.equal(getCommand(name, agent), undefined, name);
    assert.doesNotMatch(getCommandDocs(agent), /!recall|!places|!namePlace/, 'nor is the model told of them');
    bot.emit('end');
});

test('memory commands say the bot is not in the world when it has no position', () => {
    const { agent, bot } = standing('NoPosition', { worldIdentity: 'w6' });
    installWorldMemory(agent, {
        config: { fair_play: 'off', world_memory: true, host: 'localhost', port: 1 },
        memoryDir: mkdtempSync(path.join(tmpdir(), 'no-position-memory-')),
        perceptionOptions: { ...NO_BUDGETS },
    });
    const entity = bot.entity;
    try {
        for (const noPosition of [null, { id: 1 }]) {
            bot.entity = noPosition;
            assert.equal(getCommand('!recall', agent).perform(agent, 'chest'), 'You are not in the world right now.');
            assert.equal(getCommand('!places', agent).perform(agent), 'You are not in the world right now.');
            assert.equal(getCommand('!namePlace', agent).perform(agent, 'here'), 'You are not in the world right now.');
        }
    } finally {
        bot.entity = entity;
        bot.emit('end');
    }
});

test('!recall shows with the map off, and passes the map a spot when the map is on', () => {
    const map = topographyList.find(command => command.name === '!mapRecall');
    const perform = map.perform;
    map.perform = (agent, x, z) => `the map at ${x}, ${z}`;
    try {
        const agent = name => ({ prompter: { profile: { cartography_enabled: name === 'on' } }, worldMemory: {}, bot: { entity: { position: { x: 0, y: 64, z: 0 } } } });
        const recall = memoryList.find(command => command.name === '!recall');
        assert.equal(isCommandHidden(agent('off'), '!recall'), false, 'the map being off does not hide memory\'s command');
        assert.equal(isCommandHidden(agent('off'), '!overview'), true, 'it still hides the map\'s own');
        assert.equal(recall.perform(agent('on'), '120 -40'), 'the map at 120, -40');
        assert.equal(recall.perform(agent('on'), '120, -40'), 'the map at 120, -40');
        assert.match(recall.perform(agent('off'), '120 -40'), /You have not seen this world yet/, 'with the map off a spot is asked of memory');
        assert.match(recall.perform(agent('on'), 'sand'), /You have not seen this world yet/, 'anything else is asked of memory');

        // The map's own checks go with the question, as they would for !mapRecall itself.
        const inNether = { ...agent('on'), bot: { entity: { position: { x: 0, y: 64, z: 0 } }, game: { dimension: 'the_nether' } } };
        assert.match(recall.perform(inNether, '120 -40'), /^Terrain data is only available in the overworld/,
            'outside the overworld the map is not asked, so the model never gets the overworld\'s ground for the Nether');
        const blocked = { ...agent('on'), blocked_actions: ['!mapRecall'] };
        assert.match(recall.perform(blocked, '120 -40'), /You have not seen this world yet/, 'a blocked !mapRecall is not reached through !recall');
    } finally {
        map.perform = perform;
    }
});
