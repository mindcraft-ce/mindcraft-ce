// A skill that walks with movements of its own puts back the ones that were set, whichever way its walk ends:
// arrived, failed, or stopped. What walks next without setting any is then not held to another walk's limits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import registryFactory from 'prismarine-registry';
import { fixtureWorld } from './helpers/fixture_world.js';
import { diggingBot, loadGameData } from './helpers/digging_bot.js';
import { collectBlocks } from '../src/agent/library/mining.js';
import { placeBlock, breakBlockAt, goToGoal, towerFight, pickupNearbyItems, followEntity } from '../src/agent/library/skills.js';
import { guardBotActions, keepMovements, releaseAction, withAction } from '../src/agent/action_context.js';

// The movements are told apart with ===, never assert.equal: a Movements that differs would be printed whole, the
// bot, its world and its game data with it.
const noPath = () => Object.assign(new Error('No path to the goal!'), { name: 'NoPath' });

// The bot's walks end as `onGoto` says. `walked` holds the movements each was made with.
function walkingBot({ position = [0.5, 1, 0.5], items = [], onGoto = () => {} } = {}) {
    loadGameData();
    const world = fixtureWorld({ min: [-4, -4, -4], max: [12, 8, 4] });
    world.fill('stone', [-4, -1, -4], [12, 0, 4]);
    const walked = [];
    const bot = diggingBot(world, {
        position, items, onSearch: () => ({ status: 'success', path: [] }),
        onGoto: async (b, goal) => { walked.push(b.pathfinder.movements); return onGoto(b, goal); },
    });
    const before = { name: 'what was set before' };
    bot.pathfinder.movements = before;
    return { bot, before, walked };
}

// A bot in the cell it is to put cobblestone in, whose step back ends as `onGoto` says, and which is then at `at`.
function botOnTheSpot(dest, onGoto) {
    const before = { name: 'what was set before' }, walked = [];
    const bot = {
        output: '', modes: { isOn: () => false }, game: { gameMode: 'survival' },
        registry: registryFactory('1.21.4'), version: '1.21.4',
        entity: { position: dest.offset(0.5, 0, 0.5) },
        blockAt: position => ({ name: position.equals(dest) || position.y > dest.y ? 'air' : 'stone', position }),
        inventory: { findInventoryItem: () => ({ name: 'cobblestone', type: 1 }) },
        equip: () => Promise.resolve(), lookAt: () => Promise.resolve(), placeBlock: async () => {},
        pathfinder: {
            movements: before,
            setMovements(movements) { this.movements = movements; },
            goto: async () => { walked.push(bot.pathfinder.movements); await onGoto(bot); },
        },
    };
    return { bot, before, walked };
}

test('placeBlock leaves the movements as they were after its step back, taken or not', async () => {
    const dest = new Vec3(1, 64, 2);
    const stepped = botOnTheSpot(dest, bot => { bot.entity.position = dest.offset(3.5, 0, 0.5); });
    assert.equal(await placeBlock(stepped.bot, 'cobblestone', dest.x, dest.y, dest.z), true, stepped.bot.output);
    assert.equal(stepped.walked.length, 1);
    assert.ok(stepped.walked[0] !== stepped.before, 'the step back has movements of its own');
    assert.ok(stepped.bot.pathfinder.movements === stepped.before, 'put back');

    const stuck = botOnTheSpot(dest, () => { throw noPath(); });
    assert.equal(await placeBlock(stuck.bot, 'cobblestone', dest.x, dest.y, dest.z), false);
    assert.ok(stuck.bot.pathfinder.movements === stuck.before, 'put back');
});

test('placeBlock stopped in its step back leaves them as they were too', async () => {
    const dest = new Vec3(1, 64, 2);
    const controller = new AbortController();
    const owner = { id: 1, controller, signal: controller.signal, cleanups: new Set() };
    const { bot, before } = botOnTheSpot(dest, () => {
        controller.abort(Object.assign(new Error('Action cancelled'), { code: 'interrupted' }));
        throw noPath();
    });
    owner.bot = bot;
    guardBotActions(bot);
    await assert.rejects(withAction(owner, () => placeBlock(bot, 'cobblestone', dest.x, dest.y, dest.z)), /cancelled/i);
    assert.ok(bot.pathfinder.movements === before, 'put back');
});

test('a walk along a way that breaks nothing leaves the next walk free to dig', async () => {
    for (const onGoto of [() => {}, () => { throw noPath(); }]) {
        const { bot, before, walked } = walkingBot({ onGoto });
        await goToGoal(bot, { x: 6, y: 1, z: 0, isEnd: () => false, heuristic: () => 0 }).catch(() => {});
        assert.equal(walked.at(-1).canDig, false, 'this walk breaks nothing');
        assert.ok(bot.pathfinder.movements === before, 'put back');
    }
});

test('breaking a block a walk away, building up out of reach and picking up put them back', async () => {
    const digs = walkingBot({ items: ['iron_pickaxe'], onGoto: b => { b.entity.position = new Vec3(6.5, 1, 0.5); } });
    await breakBlockAt(digs.bot, 8, 0, 0);
    assert.equal(digs.walked.length, 1);
    assert.ok(digs.bot.pathfinder.movements === digs.before, 'put back');

    const towers = walkingBot({ onGoto: () => { throw noPath(); } });
    assert.equal(await towerFight(towers.bot), 'failed');
    assert.equal(towers.walked.length, 1);
    assert.ok(towers.bot.pathfinder.movements === towers.before, 'put back');

    const picks = walkingBot();
    await pickupNearbyItems(picks.bot);
    assert.ok(picks.bot.pathfinder.movements === picks.before, 'put back');
});

test('collecting a plant, stopped on the way to it, puts them back', async () => {
    const wheat = { name: 'wheat', type: 1, boundingBox: 'empty', position: new Vec3(3, 64, 0), getProperties: () => ({ age: 7 }) };
    const controller = new AbortController();
    const owner = { id: 1, controller, signal: controller.signal, cleanups: new Set() };
    const { bot, before, walked } = botOnTheSpot(new Vec3(1, 64, 2), () => {
        controller.abort(Object.assign(new Error('Action cancelled'), { code: 'interrupted' }));
        throw noPath();
    });
    Object.assign(bot, { on() {}, off() {}, emit() {}, inventory: { items: () => [] } });
    bot.pathfinder.setGoal = () => {};
    owner.bot = bot;
    guardBotActions(bot);
    await withAction(owner, () => collectBlocks(bot, 'wheat', 1, { find: () => [wheat], pickup: async () => {} })).catch(() => {});
    assert.equal(walked.length, 1);
    assert.ok(bot.pathfinder.movements === before, 'put back');
});

test('following ends with the movements as they were', async () => {
    const { bot, before } = walkingBot();
    const cow = { id: 5, name: 'cow', type: 'animal', position: new Vec3(3.5, 1, 0.5) };
    await followEntity(bot, () => cow, 4, 0.2);
    assert.ok(bot.pathfinder.movements === before, 'put back');
});

test('one walk inside another, and both stopped: what was set before the first is what is left', () => {
    const first = {}, bot = { pathfinder: { movements: first, setMovements(movements) { this.movements = movements; } } };
    const owner = { bot, cleanups: new Set(), signal: new AbortController().signal };
    let innerDone;
    withAction(owner, () => {
        keepMovements(bot);
        bot.pathfinder.setMovements({ name: 'outer' });
        innerDone = keepMovements(bot);
        bot.pathfinder.setMovements({ name: 'inner' });
    });
    releaseAction(owner);
    assert.ok(bot.pathfinder.movements === first, 'put back');
    // The next action has set its own by the time the stopped walk comes to its end.
    const next = {};
    bot.pathfinder.setMovements(next);
    innerDone();
    assert.ok(bot.pathfinder.movements === next, 'put back');
});
