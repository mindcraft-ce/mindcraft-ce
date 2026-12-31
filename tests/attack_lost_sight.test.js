// attackEntity fighting to the kill: it claims a kill only for a death the bot saw, and when the mob gets
// away from it (out of range, or out of view under queries that answer from sight) it stops the fight
// and says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Vec3 from 'vec3';
import { attackEntity } from '../src/agent/library/skills.js';
import { WORLD_QUERIES } from '../src/agent/library/world_queries.js';
import { answer } from './helpers/slots.js';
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
        pvp: { attackRange: 3.5, attacking: false, attack(entity) { this.attacking = true; onAttack(entity); }, stop() { this.attacking = false; bot.stops++; } },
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

test('under queries that answer from sight, a mob that stays out of view is not claimed as killed', async () => {
    const target = zombie();
    let hidden = false;
    const bot = fightingBot(target, () => { hidden = true; }); // it steps behind a wall as the fight starts
    answer(bot, WORLD_QUERIES, { entities: b => (hidden ? [b.entity] : [b.entity, ...Object.values(b.entities)]) });
    assert.equal(await attackEntity(bot, target, true), false);
    assert.match(bot.output, /Lost sight of zombie; it may still be alive\./);
    assert.equal(bot.pvp.attacking, false);
});

test('a mob that dies while out of view, seen only as a stand-in, is not claimed as killed', async () => {
    const target = zombie();
    // Queries like fair play's: for a moment after the mob slips out of view it hands out a stand-in.
    const standIn = Object.freeze(Object.create(target, { position: { value: new Vec3(3, 64, 0) } }));
    let phase = 'seen';
    const bot = fightingBot(target, () => { phase = 'stand-in'; });
    answer(bot, WORLD_QUERIES, { entities: b => [b.entity, ...(phase === 'seen' ? [target] : phase === 'stand-in' ? [standIn] : [])] });
    const fight = attackEntity(bot, target, true);
    // Out of view, it dies: the server stops tracking it, and the stand-in's grace runs out.
    await new Promise(resolve => setTimeout(resolve, 200));
    delete bot.entities[target.id];
    phase = 'gone';
    assert.equal(await fight, false);
    assert.match(bot.output, /Lost sight of zombie; it may still be alive\./);
    assert.equal(bot.pvp.attacking, false);
});

test('a fallen mob the bot saw lying there is a kill, whichever way it looked as the mob fell and as it was taken away', async () => {
    const target = zombie();
    const standIn = Object.freeze(Object.create(target, { position: { value: new Vec3(3, 64, 0) } }));
    let inView = true;
    const bot = fightingBot(target, () => {});
    answer(bot, WORLD_QUERIES, { entities: b => [b.entity, ...(b.entities[target.id] ? [inView ? target : standIn] : [])] });
    const after = ms => new Promise(resolve => setTimeout(resolve, ms));
    const fight = attackEntity(bot, target, true);
    // The blow knocks it off the edge of the screen; the bot's eyes catch up with it lying there, and turn away again.
    await after(800);
    inView = false;
    dies(target);
    await after(400);
    inView = true;
    await after(300);
    inView = false;
    await after(400);
    delete bot.entities[target.id];
    assert.equal(await fight, true, bot.output);
    assert.match(bot.output, /Successfully killed zombie\./);
});

// Runs a fight on a clock of its own, for a while, and says whether it ended by then and with what.
async function fightFor(t, seconds, start) {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
    let ended = null;
    start().then(won => { ended = { won }; });
    for (let i = 0; i < seconds * 2 && !ended; i++) {
        t.mock.timers.tick(500);
        for (let turns = 0; turns < 5; turns++) await new Promise(resolve => setImmediate(resolve));
    }
    return ended;
}

test('a mob that stays out of reach, with no way nearer, is given up, and the bot says so', async t => {
    // A cow in a pen, knocked back by the first hit to where the bot at the fence can't reach it.
    const target = { ...zombie(), position: new Vec3(4.2, 64, 0) };
    const bot = fightingBot(target, () => {});
    const ended = await fightFor(t, 60, () => attackEntity(bot, target, true));
    assert.deepEqual(ended, { won: false }, 'it does not stand there for good');
    assert.match(bot.output, /Could not get to the zombie/);
    assert.equal(bot.pvp.attacking, false);
});

test('a mob the bot is getting nearer to, or has in reach, is not given up', async t => {
    // A chase of twenty seconds, then a long fight within reach.
    const target = { ...zombie(), position: new Vec3(15, 64, 0) };
    const bot = fightingBot(target, () => {});
    const ended = await fightFor(t, 40, () => {
        setInterval(() => { const p = bot.entity.position; if (target.position.x - p.x > 3) bot.entity.position = p.offset(0.3, 0, 0); }, 500);
        return attackEntity(bot, target, true);
    });
    assert.equal(ended, null, bot.output);
    bot.interrupt_code = true;
});

test('a mob in plain view that the server takes away without its dying is not claimed as killed', async () => {
    const target = zombie();
    const bot = fightingBot(target, entity => { delete bot.entities[entity.id]; }); // it despawns
    assert.equal(await attackEntity(bot, target, true), false);
    assert.doesNotMatch(bot.output, /Successfully killed/);
    assert.match(bot.output, /Lost sight of zombie; it may still be alive\./);
});

test('a fight begun on where a mob was last seen turns to the mob itself once it is in view', async t => {
    // As when the bot is asked for the cow behind it: it knows where the cow was, and the fight took that record of it
    // for its target. The real cow was knocked back by the first hit, and the bot stood swinging at where it had been.
    const target = zombie();
    const standIn = Object.freeze(Object.create(target, { position: { value: new Vec3(3, 64, 0) } }));
    let inView = false;
    const attacked = [];
    const bot = fightingBot(target, entity => {
        attacked.push(entity === target ? 'the mob' : 'where it was');
        bot.pvp.target = entity;
        inView = true; // it comes into view as the bot goes for it
        if (entity === target) { dies(entity); delete bot.entities[entity.id]; }
    });
    answer(bot, WORLD_QUERIES, { entities: b => [b.entity, ...(b.entities[target.id] ? [inView ? target : standIn] : [])] });
    const late = setTimeout(() => { bot.interrupt_code = true; }, 5000);
    t.after(() => clearTimeout(late));
    assert.equal(await attackEntity(bot, standIn, true), true, bot.output);
    assert.deepEqual(attacked, ['where it was', 'the mob']);
});
