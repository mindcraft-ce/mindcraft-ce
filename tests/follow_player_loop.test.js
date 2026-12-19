// While !followPlayer runs, the modes that would make the bot pick up, hunt, light or make room do not cut in on
// it, so the follow picks up what lies near it itself, when it is up with the player. And a follow that has been
// stopped leaves the modes alone: what the next action paused stays paused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import registryFactory from 'prismarine-registry';
import rootSettings from '../settings.js';
import { ActionManager } from '../src/agent/action_manager.js';
import { guardBotActions } from '../src/agent/action_context.js';
import * as skills from '../src/agent/library/skills.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function followBot({ itemCollecting = false } = {}) {
    const me = { id: 0, type: 'player', username: 'Bot', position: new Vec3(0, 64, 0) };
    const steve = { id: 1, type: 'player', username: 'Steve', position: new Vec3(3, 64, 0) };
    const paused = new Set();
    const bot = Object.assign(new EventEmitter(), {
        username: 'Bot', output: '', interrupt_code: false, entity: me,
        registry: registryFactory(rootSettings.minecraft_version),
        entities: { 0: me, 1: steve }, players: { Steve: { username: 'Steve' } },
        inventory: { emptySlotCount: () => 30, items: () => [] },
        modes: {
            paused,
            exists: () => true,
            isOn: name => name === 'item_collecting' && itemCollecting,
            pause: name => paused.add(name),
            unpause: name => paused.delete(name),
            unPauseAll: () => paused.clear(),
        },
        pathfinder: { setMovements() {}, setGoal() {}, stop() {}, isMoving: () => false },
        nearestEntity(match) {
            const others = Object.values(this.entities).filter(entity => entity !== me && match(entity));
            return others.sort((a, b) => a.position.distanceTo(me.position) - b.position.distanceTo(me.position))[0] ?? null;
        },
    });
    return bot;
}

test('a bot following a player looks to pick up an item dropped near it', async t => {
    // the clock starts at today: itemToCollect passes over an item it tried in the two minutes before
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
    const bot = followBot({ itemCollecting: true });
    bot.entities[2] = { id: 2, name: 'item', type: 'object', position: new Vec3(1, 64, 1) };
    const searched = [];
    // the clear-path check for the item: no way there, so nothing is walked to
    bot.pathfinder.getPathFromTo = function* (movements, from, goal) {
        searched.push(goal);
        yield { result: { status: 'noPath', path: [] } };
    };
    const following = skills.followPlayer(bot, 'Steve', 3, 4);
    for (let i = 0; i < 12; i++) {
        await tick();
        t.mock.timers.tick(500);
    }
    await following;
    assert.ok(searched.some(goal => goal.x === 1 && goal.z === 1), 'the item near the bot is looked at for a pick-up');
});

test('a follow that is stopped does not unpause what the next action paused', async t => {
    t.mock.method(console, 'log', () => {});
    const bot = followBot();
    guardBotActions(bot);
    const agent = {
        bot,
        self_prompter: { isActive: () => false },
        clearBotLogs() { bot.output = ''; bot.interrupt_code = false; },
        requestInterrupt() { bot.interrupt_code = true; },
    };
    const actions = new ActionManager(agent);
    void actions.runAction('action:followPlayer', () => skills.followPlayer(bot, 'Steve', 3), { timeout: 0 });
    await wait(700); // one turn of the loop: near the player, it pauses unstuck
    assert.ok(bot.modes.paused.has('unstuck'));

    // The next action keeps the bot in place, and unstuck is not to call that being stuck.
    let still_paused = null;
    await actions.runAction('action:stay', async () => {
        bot.modes.pause('unstuck');
        await wait(700); // the old follow wakes from its sleep in this time
        still_paused = bot.modes.paused.has('unstuck');
    }, { timeout: 0 });
    assert.equal(still_paused, true, 'unstuck stays paused for as long as the stay runs');
});
