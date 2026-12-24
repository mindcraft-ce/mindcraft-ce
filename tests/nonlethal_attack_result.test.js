// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import { attackEntity } from '../src/agent/library/skills.js';
import { WORLD_QUERIES } from '../src/agent/library/world_queries.js';
import { answer } from './helpers/slots.js';
import { fixtureWorld, stubBot, NO_BUDGETS } from './helpers/fixture_world.js';
import { fairQueries, registerFairPlay, unregisterFairPlay } from '../src/agent/fairplay/fair_queries.js';
import { resolvePolicy } from '../src/agent/fairplay/policy.js';
import { createPerception } from '../src/agent/perception/perception.js';

test('non-lethal attack returns true after the attack operation completes', async () => {
    const bot = Object.assign(new EventEmitter(), {
        output: '',
        entity: { position: new Vec3(0, 64, 0) }, entities: {},
        inventory: { items: () => [] },
        interrupt_code: false,
    });
    const target = { name: 'zombie', position: new Vec3(2, 64, 0) };
    let attacked = null;
    bot.attack = async entity => { attacked = entity; };

    assert.equal(await attackEntity(bot, target, false), true);
    assert.equal(attacked, target);
});

// A bot whose walk is a cheat-mode teleport, which `onWalk` stands in for.
function walkingBot(onWalk) {
    const hits = [];
    const bot = {
        output: '', interrupt_code: false,
        entity: { position: new Vec3(0, 64, 0) }, entities: {},
        inventory: { items: () => [] },
        modes: { isOn: mode => mode === 'cheat' },
        chat: () => onWalk(bot),
        attack: entity => { hits.push(entity.name); },
    };
    return { bot, hits };
}

test('a mob still out of reach after the walk is not swung at, and the bot says so', async () => {
    const { bot, hits } = walkingBot(() => {});
    assert.equal(await attackEntity(bot, { name: 'cow', position: new Vec3(9, 64, 0) }, false), false);
    assert.deepEqual(hits, []);
    assert.match(bot.output, /Could not get close enough to the cow to hit it/);
});

test('a mob that came to the bot while its walk got nowhere is hit', async () => {
    const cow = { name: 'cow', position: new Vec3(9, 64, 0) };
    const { bot, hits } = walkingBot(() => { cow.position = new Vec3(2, 64, 0); });
    assert.equal(await attackEntity(bot, cow, false), true);
    assert.deepEqual(hits, ['cow']);
});

test('a mob that walked off while the bot went to where it had been is not swung at', async () => {
    const cow = { name: 'cow', position: new Vec3(9, 64, 0) };
    const { bot, hits } = walkingBot(walker => { walker.entity.position = cow.position; cow.position = new Vec3(20, 64, 0); });
    assert.equal(await attackEntity(bot, cow, false), false);
    assert.deepEqual(hits, []);
    assert.match(bot.output, /Could not get close enough to the cow to hit it/);
});

// A bot that knows a cow only by where it last saw it, at `seenAt`, while the cow is at `cowAt`. The cow comes into view
// once the bot has turned to the spot, if `found`.
function botWithRecord(seenAt, cowAt, found) {
    const cow = { id: 7, name: 'cow', height: 1.4, position: cowAt };
    const record = Object.freeze(Object.create(cow, { position: { value: seenAt } }));
    const { bot } = walkingBot(walker => { walker.entity.position = seenAt.offset(-2, 0, 0); });
    const hits = [], looks = [];
    bot.entities = { 7: cow };
    bot.lookAt = point => { looks.push(point); return Promise.resolve(); };
    bot.attack = entity => { hits.push(entity); };
    answer(bot, WORLD_QUERIES, { entities: () => [found && looks.length ? cow : record] });
    return { bot, cow, record, hits, looks };
}

test('where a mob was last seen is not swung at when the mob is not there', async () => {
    for (const seenAt of [new Vec3(9, 64, 0), new Vec3(2, 64, 0)]) { // after a walk, and beside the bot
        const { bot, record, hits, looks } = botWithRecord(seenAt, new Vec3(20, 64, 0), false);
        assert.equal(await attackEntity(bot, record, false), false);
        assert.deepEqual(hits, []);
        assert.equal(looks.length, 1, 'it looked');
        assert.match(bot.output, /Lost sight of cow before it could be hit/);
    }
});

test('a mob known by where it was last seen is hit itself, once the bot has turned to it', async () => {
    const { bot, cow, record, hits } = botWithRecord(new Vec3(9, 64, 0), new Vec3(10, 64, 0), true);
    assert.equal(await attackEntity(bot, record, false), true);
    assert.equal(hits.length, 1);
    assert.equal(hits[0], cow, 'the mob, not the record of it');
});

test('a mob seen again out of reach of where it was is not swung at', async () => {
    const { bot, record, hits } = botWithRecord(new Vec3(9, 64, 0), new Vec3(20, 64, 0), true);
    assert.equal(await attackEntity(bot, record, false), false);
    assert.deepEqual(hits, []);
    assert.match(bot.output, /Could not get close enough to the cow to hit it/);
});

test('a single hit under fair play with a narrow view, for a cow behind the bot', async t => {
    // The bot sees a cow, turns its back on it, and is asked to hit it: the cow has stayed, or left meanwhile.
    for (const { stays, forgets } of [{ stays: true }, { stays: false }, { stays: true, forgets: true }, { stays: false, forgets: true }]) {
        const world = fixtureWorld({ min: [-32, -4, -32], max: [32, 12, 32] });
        world.fill('stone', [-32, 0, -32], [32, 0, 32]);
        const cow = { id: 7, type: 'animal', name: 'cow', height: 1.4, width: 0.9, position: new Vec3(9.5, 1, 0.5) };
        const bot = stubBot(world, { entities: [cow] });
        let clock = 1000;
        const hits = [];
        Object.assign(bot, {
            output: '', interrupt_code: false, inventory: { items: () => [] }, modes: { isOn: mode => mode === 'cheat' },
            // The walk ends just short of where it was sent. It may take longer than the bot remembers a mob for.
            chat: () => { bot.moveTo(6.5, 1, 0.5); if (forgets) clock += 30_000; },
            attack: entity => { hits.push(entity); },
        });
        const policy = resolvePolicy({ fair_play: 'custom', fair_play_custom: { fov_degrees: 90 } });
        const perception = createPerception({ bot, rules: policy, getStateId: (x, y, z) => world.getStateId(x, y, z), now: () => clock, ...NO_BUDGETS });
        registerFairPlay(bot, { perception, policy });
        answer(bot, WORLD_QUERIES, fairQueries);
        t.after(() => { answer(bot, WORLD_QUERIES, null); unregisterFairPlay(bot); });

        await bot.lookAt(cow.position);
        assert.equal(perception.entities()[0], cow, 'the scene: in view');
        await bot.lookAt(new Vec3(-9, 1, 0.5));
        clock += 100;
        const [record] = perception.entities();
        assert.notEqual(record, cow, 'the scene: known by where it was last seen');
        if (!stays) cow.position = new Vec3(6.5, 1, 25.5); // off to the side, out of view both ways the bot faces

        const which = JSON.stringify({ stays, forgets });
        assert.equal(await attackEntity(bot, record, false), stays, `${which} ${bot.output}`);
        assert.deepEqual(hits.map(entity => entity === cow), stays ? [true] : [], which);
        if (!stays) assert.match(bot.output, /Lost sight of cow before it could be hit/, which);
    }
});
