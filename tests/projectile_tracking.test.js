// The reflexes that answer something in the air (the shield, the fireball batted back) follow each projectile
// from the moment it appears. Under a provider that answers from sight, one the bot can't see for a tick is
// left alone for that tick and answered once it is seen again; it is forgotten only when the server takes it
// away. The list of what the bot knows of is not asked for on every tick.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { startTickPhase } from '../src/utils/tick.js';
import { installReflexes } from '../src/agent/reflexes.js';
import { setWorldQueries } from '../src/agent/library/world_queries.js';

function reflexBot(offHand = null) {
    const me = { id: 0, name: 'player', type: 'player', position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) };
    const bot = new EventEmitter();
    Object.assign(bot, {
        username: 'Bot', health: 20, entity: me, entities: { 0: me }, game: { gameMode: 'survival' },
        inventory: { slots: { 45: offHand }, items: () => [] },
        uses: [], hits: [], controls: new Map(), usingHeldItem: false,
        setControlState(key, value) { this.controls.set(key, value); },
        getControlState(key) { return !!this.controls.get(key); },
        look() { return Promise.resolve(); },
        lookAt() { return Promise.resolve(); },
        attack(entity) { this.hits.push(entity.name); },
        activateItem(offHand) { this.usingHeldItem = true; this.uses.push(offHand ? 'shield' : 'main'); },
        deactivateItem() { this.usingHeldItem = false; this.uses.push('release'); },
        consume: () => Promise.resolve(),
        blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
    });
    startTickPhase(bot, 'early');
    startTickPhase(bot, 'late');
    installReflexes(bot);
    return bot;
}

const ticks = (bot, n) => { for (let i = 0; i < n; i++) bot.emit('physicsTick'); };

// A provider like fair play's: it hands out what the bot knows of, and `hidden` is out of its sight.
function sightProvider(hidden) {
    const provider = { calls: 0, entities: bot => { provider.calls++; return Object.values(bot.entities).filter(e => !hidden.has(e.id)); } };
    setWorldQueries(provider);
    return provider;
}

test('an arrow out of sight for a tick is still blocked once it is seen', t => {
    const hidden = new Set();
    sightProvider(hidden);
    t.after(() => setWorldQueries(null));
    const bot = reflexBot({ name: 'shield' });
    const arrow = { id: 30, name: 'arrow', position: new Vec3(16, 65, 0), velocity: new Vec3(-1.5, 0, 0) };
    bot.entities[30] = arrow;
    hidden.add(30);
    bot.emit('entitySpawn', arrow);
    ticks(bot, 1);
    assert.deepEqual(bot.uses, [], 'not answered while it can not be seen');
    hidden.delete(30);
    ticks(bot, 4);
    assert.deepEqual(bot.uses, ['shield'], 'the shield goes up for it once it is seen');
});

test('a fireball out of sight for a tick is still batted back once it is seen', t => {
    const hidden = new Set();
    sightProvider(hidden);
    t.after(() => setWorldQueries(null));
    const bot = reflexBot();
    const ghast = { id: 40, name: 'ghast', type: 'hostile', height: 4, position: new Vec3(20, 62, 0) };
    const fireball = { id: 41, name: 'fireball', position: new Vec3(12, 65.5, 0), velocity: new Vec3(0, 0, 0) };
    bot.entities[40] = ghast;
    bot.entities[41] = fireball;
    bot.emit('entitySpawn', fireball);
    hidden.add(41);
    ticks(bot, 1);
    hidden.delete(41);
    ticks(bot, 10);
    assert.ok(bot.hits.includes('fireball'), 'batted back');
});

test('with a shield and nothing in the air, the entity list is not asked for on every tick', t => {
    const provider = sightProvider(new Set());
    t.after(() => setWorldQueries(null));
    const bot = reflexBot({ name: 'shield' });
    ticks(bot, 20);
    // the shield looks for a mob taking aim five times a second, and the phantom reflex twice
    assert.ok(provider.calls <= 7, `asked ${provider.calls} times in 20 ticks`);
});
