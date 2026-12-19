// attackEntity fighting to the kill: it claims a kill only for a death the bot saw, and when the mob gets
// away from it (out of range, or out of view under a provider that answers from sight) it stops the fight
// and says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Vec3 from 'vec3';
import { attackEntity } from '../src/agent/library/skills.js';
import { setWorldQueries } from '../src/agent/library/world_queries.js';
import settings from '../settings.js';
import { dies } from './helpers/deaths.js';

const require = createRequire(import.meta.url);

// A bot whose fight is played by `onAttack`, called with the mob once the combat plugin is told to attack.
function fightingBot(target, onAttack) {
    const bot = {
        registry: require('prismarine-registry')(settings.minecraft_version),
        username: 'andy', output: '', interrupt_code: false,
        entity: { id: 0, position: new Vec3(0, 64, 0) },
        entities: { [target.id]: target },
        inventory: { items: () => [] },
        stops: 0,
        pvp: { attacking: false, attack(entity) { this.attacking = true; onAttack(entity); }, stop() { this.attacking = false; bot.stops++; } },
        pathfinder: { movements: null, setMovements() {} },
        nearestEntity: () => null,
    };
    return bot;
}

// Each test's zombie is a new mob, with an id of its own, as the server gives one: a death is remembered by id.
let next_id = 5;
const zombie = () => ({ id: next_id++, type: 'hostile', name: 'zombie', position: new Vec3(3, 64, 0) });

test('a mob killed in plain view is a kill, and the fight is stopped', async () => {
    const target = zombie();
    const bot = fightingBot(target, entity => { dies(entity); delete bot.entities[entity.id]; });
    assert.equal(await attackEntity(bot, target, true), true);
    assert.match(bot.output, /Successfully killed zombie\./);
    assert.equal(bot.pvp.attacking, false);
});

test('a mob that runs out of range is not claimed as killed, and the bot stops chasing it', async () => {
    const target = zombie();
    const bot = fightingBot(target, entity => { entity.position = new Vec3(60, 64, 0); }); // past the fight's reach
    assert.equal(await attackEntity(bot, target, true), false);
    assert.doesNotMatch(bot.output, /Successfully killed/);
    assert.match(bot.output, /Lost sight of zombie; it may still be alive\./);
    assert.equal(bot.pvp.attacking, false, 'the combat plugin is not left running');
});

test('under a provider that answers from sight, a mob that stays out of view is not claimed as killed', async t => {
    const target = zombie();
    let hidden = false;
    setWorldQueries({ entities: bot => (hidden ? [bot.entity] : [bot.entity, ...Object.values(bot.entities)]) });
    t.after(() => setWorldQueries(null));
    const bot = fightingBot(target, () => { hidden = true; }); // it steps behind a wall as the fight starts
    assert.equal(await attackEntity(bot, target, true), false);
    assert.match(bot.output, /Lost sight of zombie; it may still be alive\./);
    assert.equal(bot.pvp.attacking, false);
});

test('a mob that dies while out of view, seen only as a stand-in, is not claimed as killed', async t => {
    const target = zombie();
    // A provider like fair play's: for a moment after the mob slips out of view it hands out a stand-in.
    const standIn = Object.freeze(Object.create(target, { position: { value: new Vec3(3, 64, 0) } }));
    let phase = 'seen';
    setWorldQueries({ entities: bot => [bot.entity, ...(phase === 'seen' ? [target] : phase === 'stand-in' ? [standIn] : [])] });
    t.after(() => setWorldQueries(null));
    const bot = fightingBot(target, () => { phase = 'stand-in'; });
    const fight = attackEntity(bot, target, true);
    // Out of view, it dies: the server stops tracking it, and the stand-in's grace runs out.
    await new Promise(resolve => setTimeout(resolve, 200));
    delete bot.entities[target.id];
    phase = 'gone';
    assert.equal(await fight, false);
    assert.match(bot.output, /Lost sight of zombie; it may still be alive\./);
    assert.equal(bot.pvp.attacking, false);
});

test('a mob in plain view that the server takes away without its dying is not claimed as killed', async () => {
    const target = zombie();
    const bot = fightingBot(target, entity => { delete bot.entities[entity.id]; }); // it despawns
    assert.equal(await attackEntity(bot, target, true), false);
    assert.doesNotMatch(bot.output, /Successfully killed/);
    assert.match(bot.output, /Lost sight of zombie; it may still be alive\./);
});
