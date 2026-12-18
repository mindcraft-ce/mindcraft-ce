// A bow fight against a mob the bot can't see right now. Under a provider that answers from sight, a mob that
// just slipped out of view comes back as a stand-in (a different object with the same id), and one out of view
// for longer isn't in the list at all. Neither is dead: the fight is not claimed as a kill.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Vec3 from 'vec3';
import { attackEntity } from '../src/agent/library/skills.js';
import { setWorldQueries } from '../src/agent/library/world_queries.js';
import { guardBotActions, withAction } from '../src/agent/action_context.js';
import { handBusy } from '../src/agent/hand.js';
import settings from '../settings.js';

const require = createRequire(import.meta.url);

// A bot with a bow and arrows and no sword, on open ground, 8 blocks from the mob.
function archerBot(target) {
    const bow = { name: 'bow', type: 1, count: 1 };
    const arrows = { name: 'arrow', type: 2, count: 32 };
    const bot = {
        registry: require('prismarine-registry')(settings.minecraft_version),
        username: 'andy', output: '', interrupt_code: false,
        entity: { id: 0, position: new Vec3(0, 64, 0), eyeHeight: 1.62 },
        entities: { [target.id]: target },
        heldItem: bow,
        inventory: { items: () => [bow, arrows], slots: {} },
        shots: 0,
        equip: async () => {},
        look: async () => {},
        activateItem() {},
        deactivateItem() { this.shots++; },
        blockAt: position => ({ name: 'air', position, boundingBox: 'empty' }),
        pathfinder: { setMovements() {}, stop() {}, goto: async () => {} },
        nearestEntity: () => null,
    };
    return bot;
}

// Each test's zombie is a new mob, with an id of its own, as the server gives one: a death is remembered by id.
let next_id = 5;
const zombie = () => ({ id: next_id++, type: 'hostile', name: 'zombie', height: 1.95, position: new Vec3(8, 64, 0), metadata: [] });
// A death as the server tells it: the mob's health goes to nothing, then the mob is taken away.
const HEALTH = require('minecraft-data')(settings.minecraft_version).entitiesByName.zombie.metadataKeys.indexOf('health');
const dies = mob => { mob.metadata[HEALTH] = 0; };
const standInFor = mob => Object.freeze(Object.create(mob, { position: { value: mob.position.clone() } }));

test('a mob seen as a stand-in is still alive: the bot shoots at it before it claims a kill', async t => {
    const target = zombie();
    const standIn = standInFor(target);
    let dead = false;
    setWorldQueries({ entities: bot => (dead ? [bot.entity] : [bot.entity, standIn]) });
    t.after(() => setWorldQueries(null));
    const bot = archerBot(target);
    // the first arrow kills it: the server takes it away
    const loose = bot.deactivateItem;
    bot.deactivateItem = function () {
        loose.call(this);
        dies(target);
        dead = true;
        target.isValid = false;
        delete bot.entities[target.id];
    };
    assert.equal(await attackEntity(bot, target, true), true);
    assert.equal(bot.shots, 1, 'an arrow was loosed');
    assert.match(bot.output, /Successfully killed zombie\./);
});

test('a mob out of view, still tracked by the server, is not claimed as killed', async t => {
    const target = zombie();
    setWorldQueries({ entities: bot => [bot.entity] });
    t.after(() => setWorldQueries(null));
    const bot = archerBot(target);
    assert.equal(await attackEntity(bot, target, true), false);
    assert.equal(bot.shots, 0);
    assert.doesNotMatch(bot.output, /Successfully killed/);
    assert.match(bot.output, /Lost sight of zombie; it may still be alive\./);
});

test('a stop in the middle of a draw lets the bow go', async t => {
    const target = zombie();
    setWorldQueries(null);
    const bot = archerBot(target);
    const uses = [];
    bot.activateItem = () => { uses.push('draw'); };
    bot.deactivateItem = () => { uses.push('release'); };
    guardBotActions(bot);
    const controller = new AbortController();
    const owner = { id: 1, bot, controller, signal: controller.signal, cleanups: new Set() };
    const stop = setTimeout(() => controller.abort(Object.assign(new Error('Action cancelled'), { code: 'interrupted' })), 300);
    t.after(() => clearTimeout(stop));
    await withAction(owner, () => attackEntity(bot, target, true)).catch(() => {});
    assert.deepEqual(uses, ['draw', 'release']);
    assert.equal(handBusy(bot), null, 'the hand is free again');
});

// The server takes a mob away when it dies, and also when it despawns or goes out of the bot's tracking range.
// Only a death (the death event, or its health at nothing) is a kill.
test('a mob the server takes away without its dying is lost, not killed', async t => {
    const target = zombie();
    let gone = false;
    setWorldQueries({ entities: bot => (gone ? [bot.entity] : [bot.entity, target]) });
    t.after(() => setWorldQueries(null));
    const bot = archerBot(target);
    // the first arrow misses, and the zombie walks out of tracking range
    const loose = bot.deactivateItem;
    bot.deactivateItem = function () {
        loose.call(this);
        gone = true;
        target.isValid = false;
        delete bot.entities[target.id];
    };
    assert.equal(await attackEntity(bot, target, true), false);
    assert.doesNotMatch(bot.output, /Successfully killed/);
    assert.match(bot.output, /Lost sight of zombie; it may still be alive\./);
});
