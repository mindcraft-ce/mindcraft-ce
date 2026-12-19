// A stand-in bot that can dig and walk in a fixture world, for the walking and digging skills' unit tests.
//
// It builds on fixture_world.js's stubBot and adds the little of mineflayer those skills drive: digging (the
// block becomes air, and sand or gravel over it falls), a body that falls to the ground it stands on, the
// forward key that walks it into the next cell, an inventory, and a pathfinder that finds no route unless a
// test gives it one. It is not physics: a move happens at once, which is all the skills' decisions need.
import minecraftData from 'minecraft-data';
import Vec3 from 'vec3';
import settings from '../../settings.js';
import { setSettings } from '../../src/agent/settings.js';
import { initBot } from '../../src/utils/mcdata.js';
import { stubBot } from './fixture_world.js';

const GAME_VERSION = '1.21.11';
const FALLS = /^(sand|red_sand|gravel|.*_concrete_powder)$/;

let loaded = false;
/** Loads the game data the skills read (mcdata.js), the way a real bot does on login. Once per test file. */
export function loadGameData() {
    if (loaded) return;
    setSettings({ ...settings, minecraft_version: GAME_VERSION, minecraft_edition: 'java', host: '127.0.0.1', port: 1, auth: 'offline' });
    const loader = initBot('GameData');
    loader.on('error', () => {});
    loader.emit('login');
    loader.end();
    loaded = true;
}

/**
 * @param {object} world - a fixtureWorld
 * @param {object} [options]
 * @param {number[]} [options.position] - where the feet are
 * @param {string[]} [options.items] - item names in the inventory, one of each
 * @param {function} [options.onSearch] - (bot, goal) => a search result; by default no route is found
 * @param {function} [options.onGoto] - (bot, goal) => a promise for the walk; by default it rejects with NoPath
 */
export function diggingBot(world, { position = [0.5, 1, 0.5], items = [], onSearch = null, onGoto = null } = {}) {
    const registry = minecraftData(GAME_VERSION);
    const bot = stubBot(world, { position });
    const solid = (x, y, z) => world.getStateId(x, y, z) != null && bot.blockAt(new Vec3(x, y, z))?.boundingBox === 'block';
    const liquid = name => name === 'water' || name === 'lava';

    // Sand and gravel with nothing under them come down, all at once.
    const settleWorld = () => {
        let moved = true;
        while (moved) {
            moved = false;
            for (const [x, y, z] of [...world.cells()]) {
                if (!FALLS.test(world.nameAt(x, y, z) ?? '')) continue;
                if (world.nameAt(x, y - 1, z) !== 'air') continue;
                world.set(world.nameAt(x, y, z), x, y - 1, z);
                world.set('air', x, y, z);
                moved = true;
            }
        }
    };
    // The body falls until it stands on something solid, or floats in water.
    const settleBody = () => {
        const p = bot.entity.position;
        let y = Math.floor(p.y);
        while (y > -16 && !solid(Math.floor(p.x), y - 1, Math.floor(p.z)) && !liquid(world.nameAt(Math.floor(p.x), y, Math.floor(p.z)))) y--;
        bot.entity.position = new Vec3(p.x, y, p.z);
        const inWater = liquid(world.nameAt(Math.floor(p.x), y, Math.floor(p.z)));
        bot.entity.isInWater = inWater;
        bot.entity.onGround = !inWater;
    };

    let lookedAt = null;
    const look = bot.lookAt.bind(bot);
    Object.assign(bot, {
        version: GAME_VERSION,
        registry,
        output: '',
        health: 20,
        food: 20,
        oxygenLevel: 20,
        interrupt_code: false,
        modes: { exists: () => false, isOn: () => false, pause() {}, unpause() {} },
        inventory: {
            items: () => items.map((name, slot) => ({ name, type: registry.itemsByName[name].id, count: 1, slot })),
            slots: [],
            emptySlotCount: () => 36,
        },
        heldItem: null,
        tool: { equipForBlock: async () => {} },
        dug: [],
        dig(block) {
            const { x, y, z } = block.position;
            if (world.nameAt(x, y, z) !== block.name) return Promise.reject(new Error(`No ${block.name} at ${x}, ${y}, ${z}`));
            bot.dug.push(`${block.name}@${x},${y},${z}`);
            world.set('air', x, y, z);
            settleWorld();
            settleBody();
            bot.emit('blockUpdate', null, null);
            return Promise.resolve();
        },
        stopDigging() {},
        // Placing: the held block goes into the cell against the given face, when that cell is open or liquid.
        equip(item) {
            bot.heldItem = item;
            return Promise.resolve();
        },
        placeBlock(against, face) {
            const cell = against.position.plus(face);
            const there = bot.blockAt(cell);
            if (!bot.heldItem || !there || there.boundingBox === 'block') return Promise.reject(new Error('Cannot place there'));
            bot.placed.push(`${bot.heldItem.name}@${cell.x},${cell.y},${cell.z}`);
            world.set(bot.heldItem.name, cell.x, cell.y, cell.z);
            bot.emit('blockUpdate', null, null);
            return Promise.resolve();
        },
        placed: [],
        async lookAt(point, force) {
            lookedAt = point;
            await look(point, force);
        },
        // The forward key walks the body into the cell it faces, when that cell and the one over it are open,
        // and it falls from there. The other keys do nothing.
        setControlState(control, on) {
            if (control !== 'forward' || !on || !lookedAt) return;
            const p = bot.entity.position;
            const x = Math.floor(lookedAt.x), z = Math.floor(lookedAt.z), y = Math.floor(p.y);
            if (x === Math.floor(p.x) && z === Math.floor(p.z)) {
                bot.entity.position = new Vec3(lookedAt.x, p.y, lookedAt.z);
            } else {
                if (Math.abs(x - Math.floor(p.x)) + Math.abs(z - Math.floor(p.z)) !== 1) return;
                if (solid(x, y, z) || solid(x, y + 1, z)) return;
                bot.entity.position = new Vec3(x + 0.5, p.y, z + 0.5);
            }
            settleBody();
        },
        clearControlStates() {},
        pathfinder: {
            movements: null,
            searches: [],
            *getPathFromTo(movements, _start, goal) {
                bot.pathfinder.searches.push({ movements, goal });
                yield { result: onSearch?.(bot, goal) ?? { status: 'noPath', path: [] } };
            },
            setMovements(movements) { bot.pathfinder.movements = movements; },
            setGoal() {},
            stop() {},
            isMining: () => false,
            // the first tool in the inventory that harvests the block, as the pathfinder picks one
            bestHarvestTool: block => bot.inventory.items().find(item => block.harvestTools?.[item.type]) ?? null,
            goto(goal) {
                if (onGoto) return onGoto(bot, goal);
                return Promise.reject(Object.assign(new Error('No path to the goal!'), { name: 'NoPath' }));
            },
        },
    });
    settleBody();
    return bot;
}
