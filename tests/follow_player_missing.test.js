// followPlayer needs the player in view. A player who isn't online can't be followed, and the bot says so.
// One who is online but out of view may come closer, so the bot waits a while for them before it says
// they are too far away. Either way the follow fails, and a failed follow is not started again on its own:
// the command resumes when the bot is idle, which would otherwise run it every second or so, for ever.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Vec3 from 'vec3';
import { ActionManager } from '../src/agent/action_manager.js';
import * as skills from '../src/agent/library/skills.js';

// A bot alone in view. `online` lists the other players on the server, none of whom it can see.
function loneBot(online = []) {
    const me = { id: 1, type: 'player', username: 'Andy', position: new Vec3(0, 64, 0) };
    const players = Object.fromEntries(online.map(username => [username, { username }]));
    return { username: 'Andy', players, entities: { 1: me }, entity: me, output: '', interrupt_code: false,
        modes: { isOn: () => false, pause: () => {}, unpause: () => {} } };
}

test('a player who is not online is reported as not online, at once', async () => {
    const bot = loneBot();
    assert.equal(await skills.followPlayer(bot, 'Steve'), false);
    assert.match(bot.output, /Steve is not online/);
});

test('a player online but out of view is waited for, then reported as too far away', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const bot = loneBot(['Steve']);
    let result;
    const following = skills.followPlayer(bot, 'steve').then(value => { result = value; });
    for (let waited = 0; waited < 14000 && result === undefined; waited += 500) {
        await new Promise(resolve => setImmediate(resolve));
        t.mock.timers.tick(500);
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(result, undefined, 'still waiting for the player to come into view');
    for (let waited = 0; waited < 5000 && result === undefined; waited += 500) {
        t.mock.timers.tick(500);
        await new Promise(resolve => setImmediate(resolve));
    }
    await following;
    assert.equal(result, false);
    assert.match(bot.output, /steve is too far away to see/);
});

function manager() {
    const bot = Object.assign(new EventEmitter(), { output: '', interrupt_code: false });
    const agent = { bot, clearBotLogs: () => { bot.output = ''; bot.interrupt_code = false; }, requestInterrupt: () => {} };
    return new ActionManager(agent);
}

test('a resumable action that fails is not resumed on idle', async () => {
    const actions = manager();
    let runs = 0;
    const result = await actions.runAction('follow', async () => { runs++; return false; }, { resume: true, timeout: 0 });
    assert.equal(result.status, 'failed');
    assert.equal((await actions.resumeAction()).success, false);
    assert.equal(runs, 1);
});

test('a resumable action that succeeds is still resumed on idle', async () => {
    const actions = manager();
    let runs = 0;
    await actions.runAction('follow', async () => { runs++; return true; }, { resume: true, timeout: 0 });
    assert.equal((await actions.resumeAction()).success, true);
    assert.equal(runs, 2);
});

test('a follow begun on where the player was last seen goes after the live player once they are back in view', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
    const registryFactory = (await import('prismarine-registry')).default;
    const { default: settings } = await import('../settings.js');
    const bot = loneBot(['Steve']);
    bot.registry = registryFactory(settings.minecraft_version);
    const goals = [];
    const unpaused = [];
    bot.modes.unpause = name => unpaused.push(name);
    bot.pathfinder = { setMovements() {}, setGoal: goal => goals.push(goal) };
    // Out of view: what the bot knows of Steve is a stand-in, where he was last seen.
    const lastSeen = { id: 2, type: 'player', username: 'Steve', position: new Vec3(6, 64, 0) };
    bot.entities[2] = lastSeen;
    const following = skills.followPlayer(bot, 'Steve');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(goals.at(-1).entity, lastSeen);
    // He comes back into view, somewhere else.
    const live = { id: 2, type: 'player', username: 'Steve', position: new Vec3(-8, 64, 3) };
    bot.entities[2] = live;
    t.mock.timers.tick(500);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(goals.at(-1).entity, live, 'the follow goes after the live player');
    bot.interrupt_code = true;
    t.mock.timers.tick(500);
    assert.equal(await following, false, 'an interrupted follow reports that it did not finish');
    assert.equal(goals.at(-1), null, 'the follow goal is cleared');
    for (const mode of ['item_collecting', 'hunting', 'torch_placing', 'unstuck', 'elbow_room'])
        assert.ok(unpaused.includes(mode), `${mode} is unpaused`);
});
