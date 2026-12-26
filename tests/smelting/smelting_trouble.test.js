// What can go wrong around a furnace, against the pretend one (helpers/fake_furnace.js): the bot stopped while it
// opens, a furnace out of view, a full bag, one that won't open or won't take the item, someone else taking it
// over, and fuel that is only in the furnace.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { guardBotActions, withAction } from '../../src/agent/action_context.js';
import { furnaceHands } from '../../src/agent/smelting/furnace_hands.js';
import { smeltingCommands } from '../../src/agent/smelting/commands.js';
import { smeltingSkills } from '../../src/agent/smelting/smelt.js';
import { createJobs } from '../../src/agent/smelting/jobs.js';
import { javaEdition } from '../../src/agent/edition/java.js';
import { fakeFurnaceWorld } from '../helpers/fake_furnace.js';

/** Smelting in a pretend world, with a jobs book. `onSleep(t)` runs after each wait. */
function setup(options, { onSleep = () => {} } = {}) {
    const w = fakeFurnaceWorld(options);
    const book = createJobs({ scope: 'test/overworld', now: w.now });
    const t = { ...w, book, said: () => w.logs.join('\n'), fresh: () => { w.logs.length = 0; } };
    const sleep = async ms => { await w.sleep(ms); onSleep(t); };
    return Object.assign(t, smeltingSkills({ world: w.world, skills: w.skills, blockAt: w.blockAt, editionOf: () => javaEdition,
        jobs: () => book, now: w.now, sleep, timing: { hands: { stepTimeoutMs: 30, openSettleMs: 0 } } }));
}
const pos = (x, y, z) => ({ x, y, z });
/** A job of the bot's in a furnace: `loaded` of an item it put in. */
const leave = (book, at, { input = 'sand', product = 'glass', loaded, total = loaded }) => {
    book.start(at, { input, product, total });
    book.note(at, { loaded, readyAt: 0 });
};
const EMPTY = [null, null, null];

// ---- The window ----

test('stopped while a furnace opens, the bot still shuts it, and nothing is left unhandled', async () => {
    const w = fakeFurnaceWorld({ furnaces: [{ at: [3, 64, 0] }] });
    guardBotActions(w.bot);
    const stop = new AbortController();
    // The stop comes in the pause between the furnace opening and its slots being read.
    const hands = furnaceHands(w.bot, { openSettleMs: 1, wait: () => { stop.abort(new Error('Action cancelled')); return Promise.resolve(); } });
    await withAction({ bot: w.bot, signal: stop.signal }, async () => {
        const { furnace } = await hands.open({ position: w.furnaceAt(3, 64, 0).position });
        assert.ok(w.bot.currentWindow, 'it is open');
        furnace.close();
    });
    await new Promise(resolve => setImmediate(resolve)); // a rejection nobody handles fails the test here
    assert.equal(w.bot.currentWindow, null);
});

test('a stopped action leaves the window of the next one alone', async () => {
    const w = fakeFurnaceWorld({ furnaces: [{ at: [3, 64, 0] }] });
    guardBotActions(w.bot);
    const theirs = { name: 'the next action\'s chest' };
    w.bot.currentWindow = theirs;
    const opened = await withAction({ bot: w.bot, signal: AbortSignal.abort() }, () => furnaceHands(w.bot).open({ position: pos(3, 64, 0) }));
    assert.equal(opened.problem, 'I was interrupted');
    assert.equal(w.bot.currentWindow, theirs);
});

test('a furnace window that comes after the bot gave up on it is closed; the next furnace\'s own is not', async () => {
    const bot = Object.assign(new EventEmitter(), { interrupt_code: false, currentWindow: null, closed: [] });
    bot.closeWindow = window => { bot.closed.push(window.id); bot.currentWindow = null; };
    const arrive = id => { bot.currentWindow = { id, slots: [null, null, null] }; bot.emit('windowOpen', bot.currentWindow); return bot.currentWindow; };
    const hands = furnaceHands(bot, { openSettleMs: 0 });

    bot.openFurnace = () => Promise.reject(new Error('Event windowOpen did not fire within timeout of 4000ms'));
    assert.equal((await hands.open({})).problem, 'it did not open');
    arrive('late');
    assert.deepEqual(bot.closed, ['late']);

    // Given up on once more, and then another furnace opened: its window is its own.
    await hands.open({});
    bot.openFurnace = () => Promise.resolve(arrive('next'));
    assert.ok((await hands.open({})).furnace);
    assert.deepEqual(bot.closed, ['late']);
});

test('stopped while it waits for a furnace that says nothing, the bot does not wait it out', async () => {
    const t = setup({ inventory: { sand: 2, coal: 1 }, furnaces: [{ at: [3, 64, 0] }] });
    t.bot.openFurnace = () => new Promise((_, reject) => { t.bot.cancelWindowOpen = () => reject(new Error('called off')); });
    setTimeout(() => { t.bot.interrupt_code = true; }, 5);
    assert.equal(await t.smeltItem(t.bot, 'sand', 2), false);
});

// ---- Out of view ----

test('a furnace out of view is not taken for gone: collecting walks over and looks', async () => {
    const t = setup({ furnaces: [{ at: [20, 64, 0], output: { name: 'glass', count: 4 }, unseen: true }] });
    leave(t.book, pos(20, 64, 0), { loaded: 4 });
    assert.equal(await t.collectFurnace(t.bot), true, t.said());
    assert.equal(t.bag.glass, 4);
});

test('smelting again goes on with a furnace that is out of view', async () => {
    const t = setup({ inventory: { coal: 1 }, furnaces: [{ at: [20, 64, 0], input: { name: 'sand', count: 4 }, unseen: true }] });
    leave(t.book, pos(20, 64, 0), { loaded: 4 });
    assert.equal(await t.smeltItem(t.bot, 'sand', 4), true, t.said());
    assert.equal(t.bag.glass, 4);
});

test('a furnace it still can\'t see from there keeps its job; one seen to be gone loses it', async () => {
    const t = setup({ furnaces: [{ at: [20, 64, 0], output: { name: 'glass', count: 4 }, unseen: true }] });
    leave(t.book, pos(20, 64, 0), { loaded: 4 });
    t.skills.goToPosition = () => Promise.resolve(false); // no way there
    assert.equal(await t.collectFurnace(t.bot), false);
    assert.match(t.said(), /couldn't get into the furnace at 20, 64, 0: I couldn't get to where I can see it/);
    assert.ok(t.book.at(pos(20, 64, 0)), 'its glass is still there to come back for');

    const gone = setup();
    leave(gone.book, pos(3, 64, 0), { loaded: 4 });
    assert.equal(await gone.collectFurnace(gone.bot), false);
    assert.match(gone.said(), /furnace at 3, 64, 0 is gone, and the sand I had in it/);
    assert.equal(gone.book.at(pos(3, 64, 0)), null);
});

test('a furnace that goes out of view in the middle of a smelt is gone back to', async () => {
    // The bot is carried off while it waits, by water say.
    let moved = false;
    const t = setup({ inventory: { sand: 8, coal: 1 }, furnaces: [{ at: [3, 64, 0], unseen: true }] }, { onSleep: s => {
        if (!moved && s.furnaceAt(3, 64, 0).burn > 0 && !s.bot.currentWindow) { moved = true; s.bot.entity.position.x = 30; }
    } });
    t.bot.entity.position.x = 1;
    assert.equal(await t.smeltItem(t.bot, 'sand', 8), true, t.said());
    assert.ok(moved);
    assert.equal(t.bag.glass, 8);
});

// ---- A full bag ----

test('with a full bag nothing is thrown away: collecting says so and keeps the job', async () => {
    const t = setup({ inventory: { dirt: 128 }, bagSlots: 2, furnaces: [{ at: [3, 64, 0], output: { name: 'glass', count: 9 } }] });
    leave(t.book, pos(3, 64, 0), { loaded: 9 });
    assert.equal(await t.collectFurnace(t.bot), false);
    assert.deepEqual(t.dropped, {});
    assert.match(t.said(), /My bag has no room for what is done in the furnace at 3, 64, 0\. 9 glass stayed in it/);
    delete t.bag.dirt;
    assert.equal(await t.collectFurnace(t.bot), true);
    assert.equal(t.bag.glass, 9);
    assert.deepEqual(t.book.list(), []);
});

test('room for a part of the output: that is taken, and the rest waits', async () => {
    const t = setup({ inventory: { dirt: 64, glass: 60 }, bagSlots: 2, furnaces: [{ at: [3, 64, 0], output: { name: 'glass', count: 9 } }] });
    leave(t.book, pos(3, 64, 0), { loaded: 9 });
    assert.equal(await t.collectFurnace(t.bot), true);
    assert.deepEqual(t.dropped, {});
    assert.match(t.said(), /I took 4 glass\. 5 glass stayed in it until I have room/);
    assert.equal(t.book.at(pos(3, 64, 0)).collected, 4);
    assert.deepEqual(t.readyNotes(t.bot), [], 'it has just said so');
});

test('a smelt with no room for what it makes stops, says why, and counts only what it took', async () => {
    // One slot of sand goes in the furnace and frees itself; something else fills it while the bot waits.
    const t = setup({ inventory: { sand: 8, coal: 1 }, bagSlots: 2, furnaces: [{ at: [3, 64, 0] }] }, { onSleep: s => {
        if (s.furnaceAt(3, 64, 0).slots[2] && !s.bot.currentWindow) s.bag.dirt = 128;
    } });
    assert.equal(await t.smeltItem(t.bot, 'sand', 8), false);
    assert.match(t.said(), /I smelted nothing in the furnace at 3, 64, 0\. My bag is full, so I left the rest in the furnace/);
    assert.deepEqual(t.dropped, {});
    assert.ok(t.book.at(pos(3, 64, 0)));
});

test('the input that goes in makes room for what is taken out', async () => {
    const t = setup({ inventory: { sand: 4, coal: 1 }, bagSlots: 2, furnaces: [{ at: [3, 64, 0], output: { name: 'glass', count: 6 }, fuel: { name: 'coal', count: 1 } }] });
    leave(t.book, pos(3, 64, 0), { loaded: 6, total: 10 });
    assert.equal(await t.collectFurnace(t.bot), true, t.said());
    assert.equal(t.bag.glass, 6);
    assert.match(t.said(), /I took 6 glass\. I put in 4 sand more/);
});

test('clearing a furnace with no room for it leaves it there, and leaves the job', async () => {
    const t = setup({ inventory: { dirt: 64 }, bagSlots: 1, furnaces: [{ at: [3, 64, 0], input: { name: 'sand', count: 2 } }] });
    leave(t.book, pos(3, 64, 0), { loaded: 2 });
    assert.equal(await t.clearFurnace(t.bot), false);
    assert.deepEqual(t.dropped, {});
    assert.match(t.said(), /too full to take 2 sand/);
    assert.ok(t.book.at(pos(3, 64, 0)));
});

// ---- Fuel ----

test('no fuel in its bag, but some in a free furnace: that is used, though an empty one is nearer', async () => {
    const t = setup({ inventory: { sand: 10 }, furnaces: [{ at: [2, 64, 0] }, { at: [6, 64, 0], fuel: { name: 'coal', count: 20 } }] });
    assert.equal(await t.smeltItem(t.bot, 'sand', 10), true, t.said());
    assert.equal(t.bag.glass, 10);
    assert.equal(t.bag.coal, undefined, 'the coal left over isn\'t the bot\'s to take');
    assert.equal(t.furnaceAt(6, 64, 0).slots[1].count, 18);
});

test('the fuel in the furnace counts towards how many it smelts', async () => {
    const t = setup({ inventory: { sand: 24, coal: 1 }, furnaces: [{ at: [3, 64, 0], fuel: { name: 'coal', count: 2 } }] });
    assert.equal(await t.smeltItem(t.bot, 'sand', 24), true, t.said());
    assert.doesNotMatch(t.said(), /fuel for only/);
    const load = setup({ inventory: { sand: 24 }, furnaces: [{ at: [3, 64, 0], fuel: { name: 'coal', count: 2 } }] });
    assert.equal(await load.loadFurnace(load.bot, 'sand', 24), true, load.said());
    assert.match(load.said(), /fuel for only 16\. I put 16 sand in/);
});

test('no fuel anywhere: it says so, and places no furnace for it', async () => {
    const t = setup({ inventory: { sand: 4, furnace: 1 }, furnaces: [{ at: [3, 64, 0] }] });
    assert.equal(await t.smeltItem(t.bot, 'sand', 4), false);
    assert.match(t.said(), /I have no fuel to smelt sand, and no free furnace near has any/);
    assert.equal(t.bag.furnace, 1);
    assert.equal(t.bot.currentWindow, null);
});

test('loading more than a stack of logs burns none of those meant for charcoal', async () => {
    const all = setup({ inventory: { oak_log: 100 }, furnaces: [{ at: [3, 64, 0] }] });
    assert.equal(await all.loadFurnace(all.bot, 'oak_log', 100), false);
    assert.match(all.said(), /no fuel to smelt oak_log.*Smelt fewer than all my logs/);
    assert.deepEqual(all.bag, { oak_log: 100 });

    const spare = setup({ inventory: { oak_log: 111 }, furnaces: [{ at: [3, 64, 0] }] });
    assert.equal(await spare.loadFurnace(spare.bot, 'oak_log', 100), true, spare.said());
    assert.match(spare.said(), /made 11 oak_log into oak_planks.*36 more oak_log go in when there is room/);
    assert.equal(spare.bag.oak_log, 36, 'and it has the 36');
});

// ---- Far off ----

test('a job too far to walk to is said to be there, not denied', async () => {
    const t = setup({ furnaces: [{ at: [100, 64, 0], output: { name: 'glass', count: 4 } }] });
    leave(t.book, pos(100, 64, 0), { loaded: 4 });
    assert.match(t.readyNotes(t.bot)[0], /should be done \(it is 101 blocks away; go near it, then !collectFurnace\)/);
    assert.equal(await t.collectFurnace(t.bot), false);
    assert.match(t.said(), /furnace at 100, 64, 0, with sand of mine in it, is 101 blocks away/);
    assert.match(t.furnacesText(t.bot), /furnace at 100, 64, 0 \(101 blocks away\): 4 sand into glass/);
    assert.ok(t.book.at(pos(100, 64, 0)));
    t.fresh();
    assert.equal(await t.smeltItem(t.bot, 'sand', 4), false);
    assert.match(t.said(), /no sand to smelt here\. I left some in the furnace at 100, 64, 0/);
});

// ---- A furnace it placed ----

test('a furnace it places that won\'t open is picked back up, or said to be there', async () => {
    const t = setup({ inventory: { sand: 4, coal: 1, furnace: 1, stone_pickaxe: 1 }, placedNeverOpen: true });
    assert.equal(await t.smeltItem(t.bot, 'sand', 4), false);
    assert.match(t.said(), /I placed my furnace at .*did not open.*I picked my furnace back up/);
    assert.equal(t.bag.furnace, 1);
    assert.deepEqual(t.book.list(), []);

    const bare = setup({ inventory: { sand: 4, coal: 1, furnace: 1 }, placedNeverOpen: true });
    assert.equal(await bare.smeltItem(bare.bot, 'sand', 4), false);
    assert.match(bare.said(), /I left my furnace at .*it takes a pickaxe/);
});

test('one placed to share a smelt that won\'t open is picked back up too', async () => {
    const t = setup({ inventory: { sand: 32, coal: 9, furnace: 1, stone_pickaxe: 1 }, furnaces: [{ at: [3, 64, 0] }], placedNeverOpen: true });
    assert.equal(await t.smeltItem(t.bot, 'sand', 32), true, t.said());
    assert.equal(t.bag.furnace, 1);
    assert.match(t.said(), /I picked my furnace back up/);
});

test('stopped right after placing a furnace, the bot remembers it, and collecting picks it up', async () => {
    const t = setup({ inventory: { sand: 4, coal: 1, furnace: 1, stone_pickaxe: 1 } });
    const { placeBlock } = t.skills;
    t.skills.placeBlock = async (...args) => { const done = await placeBlock(...args); t.bot.interrupt_code = true; return done; };
    assert.equal(await t.smeltItem(t.bot, 'sand', 4), false);
    assert.equal(t.book.list().length, 1);
    assert.match(t.furnacesText(t.bot), /one I placed, with nothing left to smelt in it/);
    t.bot.interrupt_code = false;
    await t.collectFurnace(t.bot);
    assert.match(t.said(), /is empty\. I picked my furnace back up/);
    assert.equal(t.bag.furnace, 1);
    assert.deepEqual(t.book.list(), []);
});

// ---- Someone else ----

test('someone else has taken its furnace over: the job is ended, and with no sand it says that', async () => {
    const t = setup({ inventory: { coal: 1 }, furnaces: [{ at: [3, 64, 0], input: { name: 'raw_iron', count: 5 } }, { at: [6, 64, 0] }] });
    leave(t.book, pos(3, 64, 0), { loaded: 8 });
    assert.equal(await t.smeltItem(t.bot, 'sand', 8), false);
    assert.match(t.said(), /in use \(5 raw_iron in it\), so I left it alone\. I have no sand to smelt/);
    assert.equal(t.book.at(pos(3, 64, 0)), null);
    assert.deepEqual(t.events.filter(e => e.startsWith('open')), ['open 3,64,0'], 'no other furnace is opened for nothing');
});

test('its sand gone from the furnace, and none in its bag: it says so', async () => {
    const t = setup({ inventory: { coal: 1 }, furnaces: [{ at: [3, 64, 0] }] });
    leave(t.book, pos(3, 64, 0), { loaded: 8 });
    assert.equal(await t.smeltItem(t.bot, 'sand', 8), false);
    assert.match(t.said(), /The sand I had left in the furnace at 3, 64, 0 is gone, and I carry none/);
    assert.deepEqual(t.book.list(), []);
});

test('a furnace found in use is not asked again to share the smelt', async () => {
    const t = setup({ inventory: { sand: 60, coal: 12 }, furnaces: [{ at: [2, 64, 0], input: { name: 'raw_iron', count: 5 } }, { at: [4, 64, 0] }, { at: [6, 64, 0] }] });
    assert.equal(await t.smeltItem(t.bot, 'sand', 60), true, t.said());
    assert.equal(t.said().match(/is in use/g).length, 1, t.said());
    assert.equal(t.events.filter(e => e === 'open 2,64,0').length, 1);
});

test('glass that a hopper takes is not counted, and the bot says it went', async () => {
    const t = setup({ inventory: { sand: 8, coal: 1 }, furnaces: [{ at: [3, 64, 0] }] }, { onSleep: s => { s.furnaceAt(3, 64, 0).slots[2] = null; } });
    assert.equal(await t.smeltItem(t.bot, 'sand', 8), false);
    assert.match(t.said(), /8 glass had gone from the furnace at 3, 64, 0 before I took them/);
});

test('a furnace that doesn\'t take the item is said not to, and the fuel comes back', async () => {
    const t = setup({ inventory: { sand: 8, coal: 1 }, furnaces: [{ at: [3, 64, 0], refusesInput: true }] });
    assert.equal(await t.smeltItem(t.bot, 'sand', 8), false);
    assert.match(t.said(), /The furnace at 3, 64, 0 didn't take the sand/);
    assert.deepEqual(t.bag, { sand: 8, coal: 1 });
    assert.deepEqual(t.furnaceAt(3, 64, 0).slots, EMPTY);
});

test('food eaten while the rest cooks still counts as smelted', async () => {
    const t = setup({ inventory: { beef: 70, coal: 10 }, furnaces: [{ at: [3, 64, 0] }] }, { onSleep: s => {
        if (s.bag.cooked_beef > 3 && !s.ate) { s.ate = true; s.bag.cooked_beef -= 2; }
    } });
    assert.equal(await t.smeltItem(t.bot, 'beef', 70), true, t.said());
    assert.ok(t.ate);
    assert.match(t.said(), /I smelted 70 beef into cooked_beef/);
});

// ---- Gear, and the commands ----

test('gear goes in one at a time: the slot holds no more', async () => {
    const t = setup({ inventory: { iron_sword: 3, coal: 3 }, furnaces: [{ at: [3, 64, 0] }] });
    assert.equal(await t.smeltItem(t.bot, 'iron_sword', 3), true, t.said());
    assert.equal(t.bag.iron_nugget, 3);
});

test('the commands work on the module\'s own smelting, whatever answers the slot', async () => {
    const calls = [];
    const way = { loadFurnace: (_bot, ...args) => calls.push(['load', ...args]), collectFurnace: () => calls.push(['collect']), furnacesText: () => 'none' };
    const commands = Object.fromEntries(smeltingCommands(way).map(({ command }) => [command.name, command]));
    const agent = { bot: {}, actions: { runAction: async (_label, fn) => { await fn(); return { message: 'ok' }; } } };
    await commands['!loadFurnace'].perform(agent, 'sand', 9);
    await commands['!collectFurnace'].perform(agent);
    assert.equal(commands['!furnaces'].perform(agent), 'none');
    assert.deepEqual(calls, [['load', 'sand', 9], ['collect']]);
});
