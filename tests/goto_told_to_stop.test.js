// Whoever runs a trip stops its walk with the pathfinder's stop: the bot is hurt, or this part of the trip has taken too
// long. The walk is over then. Tried again, or gone on with in hops, it walks a hurt bot on, and runs beside the walk
// that comes after it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import minecraftData from 'minecraft-data';
import pf from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import settings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import { initBot } from '../src/utils/mcdata.js';
import { goToGoal, goToPosition } from '../src/agent/library/skills.js';

const version = '1.21.11';
const named = (name, message) => Object.assign(new Error(message), { name });

// A bot that walks and never arrives, until it is stopped, its goal is taken away or `bot.fail` ends its walk. The walks
// it is sent on are counted.
function walkingBot() {
    const bot = new EventEmitter();
    let end = null;
    const over = error => { const done = end; end = null; done?.(error); };
    Object.assign(bot, {
        registry: minecraftData(version), version, game: { minY: -64 }, output: '', heldItem: null, walks: 0,
        entity: { position: new Vec3(0, 64, 0) },
        modes: { isOn: () => false },
        blockAt: () => null,
        inventory: { items: () => [] },
        fail: over,
        pathfinder: {
            goal: null,
            *getPathFromTo() { yield { result: { status: 'success', path: [] } }; },
            setMovements() {},
            bestHarvestTool: () => null,
            stop() {
                if (!end) return;
                bot.emit('path_stop');
                over(named('PathStopped', 'Path was stopped before it could be completed!'));
            },
            setGoal(goal) { bot.pathfinder.goal = goal; if (goal === null) over(named('GoalChanged', 'The goal was changed')); },
            goto(goal) { bot.pathfinder.goal = goal; bot.walks++; return new Promise((resolve, reject) => { end = reject; }); },
        },
    });
    return bot;
}

function loadGameData() {
    setSettings({ ...settings, minecraft_version: version, minecraft_edition: 'java', host: '127.0.0.1', port: 1, auth: 'offline' });
    const loader = initBot('GameData');
    loader.on('error', () => {});
    loader.emit('login');
    loader.end();
}

/** Until the bot has been sent on this many walks, or a few seconds have gone by. */
async function walking(bot, walks = 1) {
    for (let i = 0; i < 600 && bot.walks < walks; i++) await new Promise(resolve => setTimeout(resolve, 5));
}

/** What a walk comes to, or 'goes on' once the bot is sent on walk number `next`. That one is ended, for the test to end. */
async function outcome(bot, walk, next = 2) {
    const came = await Promise.race([walk.then(value => value, error => error.name), walking(bot, next).then(() => 'goes on')]);
    bot.interrupt_code = true;
    bot.pathfinder.setGoal(null);
    return came;
}

test('a walk to a far spot that is told to stop ends there, and is not gone on with in hops', async () => {
    loadGameData();
    const bot = walkingBot();
    const walk = goToPosition(bot, 100, 64, 0, 1);
    await walking(bot);
    bot.pathfinder.stop();
    assert.equal(await outcome(bot, walk), false, 'the walk is over');
    assert.equal(bot.walks, 1);
    assert.match(bot.output, /Pathfinding stopped: The walk was told to stop/);
    assert.equal(bot.listenerCount('path_stop'), 0);
});

test('a walk to far below that is told to stop is not gone on with by digging down', async () => {
    loadGameData();
    const bot = walkingBot();
    const walk = goToPosition(bot, 3, 50, 0, 1);
    await walking(bot);
    bot.pathfinder.stop();
    assert.equal(await outcome(bot, walk), false);
    assert.doesNotMatch(bot.output, /digging down/);
});

test('a walk that is told to stop as it fails is not tried again, and one that only fails is', async () => {
    loadGameData();
    for (const told of [true, false]) {
        const bot = walkingBot();
        const walk = goToGoal(bot, new pf.goals.GoalNear(100, 64, 0, 1));
        await walking(bot);
        if (told) bot.emit('path_stop');
        bot.entity.position = new Vec3(10, 64, 0); // nearer, so it is worth another search
        bot.fail(named('Timeout', 'Took too long to decide path to goal!'));
        assert.equal(await outcome(bot, walk), told ? 'PathStopped' : 'goes on');
    }
});
