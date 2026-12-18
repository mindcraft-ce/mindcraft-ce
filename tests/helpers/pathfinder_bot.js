// A stand-in bot for running the patched mineflayer-pathfinder without a server: a real prismarine world and
// real player physics, with digging and placing left pending until the test finishes them, the way a server
// answers some ticks later. The pathfinder walks, digs and places on it as on a real bot, tick by tick.
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';

const require = createRequire(import.meta.url);
export const VERSION = '1.21.11';

/**
 * @param {object} options
 * @param {(x: number, y: number, z: number) => string} options.blocks - the block name at a position, for the
 *   world within -16..31 on x and z and 60..90 on y; outside that nothing is loaded
 * @param {Vec3} options.position - where the bot stands
 * @param {{name: string, count: number}[]} [options.items] - what it carries
 */
export function pathfinderBot({ blocks, position, items = [] }) {
    const registry = minecraftData(VERSION);
    const Chunk = require('prismarine-chunk')(registry);
    const World = require('prismarine-world')(registry);
    const { Physics, PlayerState } = require('prismarine-physics');
    const world = new World(null).sync;
    for (let cx = -1; cx <= 1; cx++) {
        for (let cz = -1; cz <= 1; cz++) {
            const chunk = new Chunk({ minY: -64, worldHeight: 384 });
            for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) for (let y = 60; y <= 90; y++) {
                const name = blocks(cx * 16 + x, y, cz * 16 + z);
                if (name !== 'air') chunk.setBlockStateId(new Vec3(x, y, z), registry.blocksByName[name].defaultState);
            }
            world.setColumn(cx, cz, chunk);
        }
    }

    const bot = new EventEmitter();
    bot.setMaxListeners(100);
    Object.assign(bot, {
        registry,
        version: VERSION,
        majorVersion: '1.21',
        supportFeature: registry.supportFeature,
        game: { minY: -64, height: 384, gameMode: 'survival', dimension: 'overworld' },
        world,
        physics: Physics(registry, world),
        food: 20,
        oxygenLevel: 20,
        entities: {},
        jumpTicks: 0,
        jumpQueued: false,
        fireworkRocketDuration: 0,
        heldItem: null,
        targetDigBlock: null,
        entity: {
            position: position.clone(), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, height: 1.8, width: 0.6,
            eyeHeight: 1.62, onGround: true, isInWater: false, isInLava: false, isInWeb: false,
            isCollidedHorizontally: false, isCollidedVertically: false, elytraFlying: false, effects: {}, attributes: {},
        },
        controlState: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false },
        // What the pathfinder asked of the "server", in order: {kind: 'dig' | 'place', block, face, finish, fail}
        requests: [],
    });
    bot.entities[0] = bot.entity;
    const stacks = items.map((item, slot) => ({ ...item, type: registry.itemsByName[item.name].id, slot: 36 + slot }));
    bot.inventory = { items: () => stacks.filter(item => item.count > 0), slots: new Array(46).fill(null) };

    bot.blockAt = pos => world.getBlock(pos.floored());
    // A block changing, as a server's block update does: the world first, then the events mineflayer emits.
    bot.setBlock = (pos, name) => {
        const old = bot.blockAt(pos);
        world.setBlockStateId(pos.floored(), registry.blocksByName[name].defaultState);
        const now = bot.blockAt(pos);
        bot.emit('blockUpdate', old, now);
        bot.emit(`blockUpdate:${pos.floored()}`, old, now);
    };

    bot.setControlState = (control, state) => { bot.controlState[control] = state; };
    bot.getControlState = control => bot.controlState[control];
    bot.clearControlStates = () => { for (const control in bot.controlState) bot.controlState[control] = false; };
    bot.look = (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; return Promise.resolve(); };
    bot.lookAt = point => {
        const delta = point.minus(bot.entity.position.offset(0, bot.entity.eyeHeight, 0));
        return bot.look(Math.atan2(-delta.x, -delta.z), Math.atan2(delta.y, Math.hypot(delta.x, delta.z)));
    };
    bot.equip = item => { bot.heldItem = item; return Promise.resolve(); };
    bot.activateBlock = () => Promise.resolve();

    // A request the test answers: finish() as the server doing it, fail() as the server refusing it. A dig's
    // finish() can name what is left in the block's place: water, where ice is broken.
    // A dig stopped while the server's update that ends it is being handed round (by a listener that hears of
    // the update first) is aborted all the same, as with mineflayer: entry.aborted.
    const request = (kind, block, face, done) => new Promise((resolve, reject) => {
        const entry = { kind, block, face, settled: false, aborted: false };
        entry.finish = result => {
            if (entry.settled) return;
            entry.settled = true;
            done(result);
            if (entry.aborted) reject(new Error('Digging aborted'));
            else resolve();
        };
        entry.fail = (error = new Error(`${kind} refused`)) => { if (entry.settled) return; entry.settled = true; reject(error); };
        bot.requests.push(entry);
    });
    // As mineflayer's: the dig ends in its own listener for the block's update, which hears of it after the
    // generic blockUpdate listeners (prismarine-world emits that one first).
    bot.dig = block => {
        bot.targetDigBlock = block;
        return request('dig', block, null, (result = 'air') => {
            bot.setBlock(block.position, result);
            if (bot.targetDigBlock !== block) return; // stopped on the way
            bot.targetDigBlock = null;
            bot.emit('diggingCompleted', bot.blockAt(block.position));
        });
    };
    bot.stopDigging = () => {
        const block = bot.targetDigBlock;
        if (!block) return;
        const dig = bot.requests.find(entry => entry.kind === 'dig' && entry.block === block && !entry.aborted);
        bot.targetDigBlock = null;
        bot.emit('diggingAborted', block);
        if (!dig) return;
        dig.aborted = true;
        dig.fail(new Error('Digging aborted'));
    };
    bot.placeBlock = (reference, face) => request('place', reference, face, () => {
        const held = stacks.find(item => item === bot.heldItem);
        if (held) held.count--;
        bot.setBlock(reference.position.plus(face), registry.items[bot.heldItem.type].name);
    });

    require('mineflayer-pathfinder').pathfinder(bot);
    // The bot's own physics runs after the pathfinder has set the keys for the tick, as mineflayer's does.
    bot.on('physicsTick', () => {
        const state = new PlayerState(bot, { ...bot.controlState });
        bot.physics.simulatePlayer(state, world);
        state.apply(bot);
    });
    // Ticks of the game, with the promises the last one settled given their turn in between. The pathfinder
    // times everything with performance.now(): its waits, and how long the search may think in a tick. Here that
    // clock is the game's, not the machine's, so a test runs the same on a busy machine: each tick moves it on
    // 50 ms, and each reading of it a twentieth of a millisecond, about the search's own pace. bot.end() puts the
    // real clock back.
    let clock = 0;
    performance.now = () => (clock += 0.05);
    bot.end = () => { delete performance.now; };
    bot.tick = async (count = 1) => {
        for (let i = 0; i < count; i++) {
            bot.emit('physicsTick');
            await new Promise(resolve => setImmediate(resolve));
            clock = Math.ceil(clock / 50) * 50;
        }
    };
    // The request still waiting for the server's answer, if any.
    bot.pending = kind => bot.requests.find(entry => entry.kind === kind && !entry.settled);
    return bot;
}
