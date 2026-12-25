// The hollow-block reflex holds jump and forward to climb out of a composter, a cauldron or a hopper. Whenever it
// stops steering, for whatever reason, it lets go of them: otherwise the next action walks with them held down.
// An action that stands in a hollow block on purpose pauses the reflex by name for as long as it runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { startTickPhase } from '../src/utils/tick.js';
import { pauseReflex, unpauseReflex } from '../src/agent/tick_reflexes/reflexes.js';
import { installReflexes } from './helpers/tick_reflexes.js';
import { withAction, releaseAction } from '../src/agent/action_context.js';

function botInComposter() {
    const composter = { name: 'composter', boundingBox: 'block' };
    const air = { name: 'air', boundingBox: 'empty' };
    const state = { preservation: true };
    const bot = new EventEmitter();
    Object.assign(bot, {
        username: 'Bot', health: 20, output: '', interrupt_code: false,
        entity: { position: new Vec3(0.5, 64.5, 0.5), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
        entities: {}, game: { gameMode: 'survival' },
        inventory: { slots: { 45: null }, items: () => [] },
        controls: new Map(),
        setControlState(key, value) { this.controls.set(key, value); },
        getControlState(key) { return !!this.controls.get(key); },
        look() { return Promise.resolve(); },
        blockAt: pos => (pos.x === 0 && pos.y === 64 && pos.z === 0 ? composter : air),
        modes: { isOn: name => name === 'self_preservation' && state.preservation },
    });
    startTickPhase(bot, 'early');
    startTickPhase(bot, 'late');
    installReflexes(bot);
    return { bot, state };
}

const held = bot => ({ jump: bot.getControlState('jump'), forward: bot.getControlState('forward') });

test('turning self_preservation off while climbing out lets go of jump and forward', () => {
    const { bot, state } = botInComposter();
    bot.emit('physicsTick');
    assert.deepEqual(held(bot), { jump: true, forward: true });
    state.preservation = false;
    bot.emit('physicsTick');
    assert.deepEqual(held(bot), { jump: false, forward: false });
});

test('switching to creative while climbing out lets go of jump and forward', () => {
    const { bot } = botInComposter();
    bot.emit('physicsTick');
    bot.game.gameMode = 'creative';
    bot.emit('physicsTick');
    assert.deepEqual(held(bot), { jump: false, forward: false });
});

test('an action can pause the reflex by name, and it is back when the action ends', () => {
    const { bot } = botInComposter();
    bot.emit('physicsTick');
    const owner = { bot, signal: new AbortController().signal, cleanups: new Set() };
    withAction(owner, () => pauseReflex(bot, 'hollow_blocks'));
    bot.emit('physicsTick');
    assert.deepEqual(held(bot), { jump: false, forward: false }, 'paused, it lets go');
    bot.emit('physicsTick');
    assert.deepEqual(held(bot), { jump: false, forward: false }, 'and stays out of the way');

    releaseAction(owner);
    bot.emit('physicsTick');
    assert.deepEqual(held(bot), { jump: true, forward: true }, 'the action over, it climbs out again');

    pauseReflex(bot, 'hollow_blocks');
    bot.emit('physicsTick');
    assert.equal(bot.getControlState('jump'), false);
    unpauseReflex(bot, 'hollow_blocks');
    bot.emit('physicsTick');
    assert.equal(bot.getControlState('jump'), true);

    assert.throws(() => pauseReflex(bot, 'no_such_reflex'), /Unknown reflex/);
});

// The pathfinder plans paths over hollow blocks, and climbs out of one itself as the next step of its path. While it
// is walking a path the reflex leaves the keys and the look to it, and takes over again only when nothing walks the bot.
test('the reflex leaves a bot the pathfinder is walking through a hollow block to the pathfinder', () => {
    const { bot } = botInComposter();
    let moving = true;
    const looks = [];
    bot.look = (yaw, pitch) => { looks.push(yaw); return Promise.resolve(); };
    bot.pathfinder = { isMoving: () => moving };
    // the pathfinder has set its keys for this tick (it runs first): walk on, no jump
    bot.setControlState('forward', true); bot.setControlState('jump', false);
    bot.emit('physicsTick');
    assert.deepEqual(held(bot), { jump: false, forward: true }, 'the pathfinder keeps its keys');
    assert.deepEqual(looks, [], 'and its look');

    moving = false;
    bot.setControlState('forward', false);
    bot.emit('physicsTick');
    assert.deepEqual(held(bot), { jump: true, forward: true }, 'left standing in it, the bot climbs out');

    // a path starts while it is climbing out: the pathfinder's keys for the tick are left as they are
    moving = true;
    bot.setControlState('jump', false);
    bot.emit('physicsTick');
    assert.deepEqual(held(bot), { jump: false, forward: true });
});
