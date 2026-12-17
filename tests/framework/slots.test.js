// Slots: a question with one answer, the fallback when no module gives one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ask, createKernel, defineSlot, kernelFor, kernelOf, runAlone } from '../../src/agent/framework/index.js';
import { answer } from '../helpers/slots.js';

const storer = () => defineSlot({ name: 'storer', about: 'How the bot puts things away in chests' });

test('a slot is checked when it is defined', () => {
    assert.throws(() => defineSlot({ name: 'Storer', about: 'x' }), /a slot's name is lower case/);
    assert.throws(() => defineSlot({ name: 'storer' }), /slot "storer" needs a line that says what it asks/);
    assert.throws(() => defineSlot({ name: 'storer', about: 'x', merge: true }), /merge is a function/);
    assert.throws(() => defineSlot({ name: 'storer', about: 'x', default: null }), /slot "storer" has "default", which no slot has/);
    const slot = storer();
    assert.ok(Object.isFrozen(slot));
    assert.deepEqual(slot, { kind: 'slot', name: 'storer', about: 'How the bot puts things away in chests', fallback: null, merge: null });
});

test('the answer is the fallback until a module provides one, and again when that module\'s stretch ends', () => {
    const slot = defineSlot({ name: 'reach', about: 'How far the bot hits', fallback: 5 });
    const kernel = createKernel();
    assert.equal(kernel.ask(slot), 5);
    kernel.add({ name: 'fair', setup: ctx => ctx.at('spawn', life => life.provide(slot, 3)) });
    assert.equal(kernel.ask(slot), 5);
    kernel.enter('spawn');
    assert.equal(kernel.ask(slot), 3);
    kernel.enter('spawn');
    assert.equal(kernel.ask(slot), 3);
    kernel.dispose();
    assert.equal(kernel.ask(slot), 5);
});

test('a module asks through its ctx, at the moment it needs the answer, whatever order the modules are in', () => {
    const slot = storer();
    const kernel = createKernel();
    let asker = null;
    kernel.load([
        { name: 'farming', setup: ctx => { asker = () => ctx.ask(slot); } },
        { name: 'storage', setup: ctx => ctx.provide(slot, 'the storer') },
    ]);
    assert.equal(asker(), 'the storer');
});

test('two modules may not answer the same slot, and the error names both', () => {
    const slot = storer();
    const kernel = createKernel();
    kernel.add({ name: 'storage', setup: ctx => ctx.provide(slot, 'a') });
    assert.throws(() => kernel.add({ name: 'other', setup: ctx => ctx.provide(slot, 'b') }),
        /Module "other" failed to set up: "other" cannot provide "storer": "storage" already does/);
    assert.equal(kernel.ask(slot), 'a');
});

test('two slots may not share a name, and only a slot is a slot', () => {
    const kernel = createKernel();
    kernel.provide(storer(), 'a');
    assert.throws(() => kernel.ask(storer()), /Two points are called "storer"/);
    assert.throws(() => kernel.provide({ name: 'storer' }, 'b'), /expected a slot \(made with defineSlot\), got object/);
    assert.throws(() => kernel.ask(undefined), /expected a slot/);
});

test('a slot whose provider may answer part of it is made whole from the fallback', () => {
    const queries = defineSlot({
        name: 'world_queries', about: 'What the bot knows of the world',
        fallback: Object.freeze({ blockAt: () => 'raw block', entities: () => 'raw entities' }),
        merge: (fallback, given) => Object.freeze({ ...fallback, ...given }),
    });
    const kernel = createKernel();
    const takeBack = kernel.provide(queries, { blockAt: () => 'seen block' }, 'test');
    assert.equal(kernel.ask(queries).blockAt(), 'seen block');
    assert.equal(kernel.ask(queries).entities(), 'raw entities');
    takeBack();
    assert.equal(kernel.ask(queries), queries.fallback);
});

test('code handed only the bot asks by it; a bot no kernel knows gets the fallback', () => {
    const slot = defineSlot({ name: 'reach', about: 'How far the bot hits', fallback: 5 });
    const agent = { bot: {} };
    const kernel = createKernel({ agent }).bind(agent.bot);
    kernel.provide(slot, 3);
    assert.equal(ask(agent.bot, slot), 3);
    assert.equal(ask(agent, slot), 3);
    assert.equal(ask({}, slot), 5);
    assert.equal(ask(null, slot), 5);
});

test('a host can stand in for a slot\'s provider, or leave its answer out, and take that back', () => {
    const slot = defineSlot({ name: 'reach', about: 'How far the bot hits', fallback: 5 });
    const kernel = createKernel();
    const putBack = kernel.standIn(slot, slot.fallback);
    kernel.add({ name: 'fair_play', setup: ctx => { ctx.provide(slot, 3); } });
    assert.equal(kernel.ask(slot), 5, 'the module\'s answer is left out, though it came later');
    assert.match(kernel.describe(), /reach {2}fair_play \(a host stands in\)/);
    putBack();
    assert.equal(kernel.ask(slot), 3);
    const stop = kernel.standIn(slot, 4);
    assert.equal(kernel.ask(slot), 4);
    stop();
    assert.equal(kernel.ask(slot), 3);
});

test('the listing names each answered slot and who answers it', () => {
    const kernel = createKernel();
    kernel.add({ name: 'storage', setup: ctx => { ctx.provide(storer(), 'a'); } });
    kernel.provide(defineSlot({ name: 'fetcher', about: 'How the bot takes things out of chests' }), 'b', 'test');
    assert.match(kernel.describe(), /# Slots, by name, with who provides each\nfetcher {2}test\nstorer {3}storage\n\n# Pipelines/);
});

test('a module run by hand gets the agent a kernel, and the next one run on it shares that kernel', () => {
    const slot = storer();
    const bot = Object.assign(new EventEmitter(), { game: { dimension: 'overworld' } });
    const agent = { name: 'andy', bot, prompter: { profile: { name: 'andy' } } };
    const seen = [];
    const storage = { name: 'storage', enabled: config => config.chest_sorting === true, setup: ctx => {
        ctx.provide(slot, `storer in ${ctx.options.dir} for ${ctx.profile.name}`);
        ctx.at('spawn', () => seen.push('spawn'));
        return 'storage handle';
    } };
    assert.equal(runAlone(storage, { name: 'other', bot: {} }, { config: {} }), null);
    assert.equal(runAlone(storage, agent, { config: { chest_sorting: true }, dir: '/tmp/x' }), 'storage handle');
    assert.equal(ask(bot, slot), 'storer in /tmp/x for andy');
    assert.equal(runAlone({ name: 'farming', setup: ctx => ctx.ask(slot) }, agent), 'storer in /tmp/x for andy');
    assert.equal(kernelFor(agent), kernelOf(bot));
    bot.emit('spawn');
    assert.deepEqual(seen, ['spawn']);
    // Set up twice it is an error; one its settings left off can be set up again with others.
    assert.throws(() => runAlone(storage, agent, { config: { chest_sorting: true } }), /Two modules are called "storage"/);
    const other = { name: 'other', bot: {} };
    assert.equal(runAlone(storage, other, { config: {} }), null);
    assert.equal(runAlone(storage, other, { config: { chest_sorting: true }, dir: '/tmp/y' }), 'storage handle');
});

test('a host that stands in with part of an answer gets the rest from the fallback, as a provider does', () => {
    const queries = defineSlot({ name: 'queries', about: 'Searches', fallback: { find: () => 'raw find', at: () => 'raw at' }, merge: (raw, given) => ({ ...raw, ...given }) });
    const kernel = createKernel();
    const back = kernel.standIn(queries, { find: () => 'what was seen' });
    assert.deepEqual([kernel.ask(queries).find(), kernel.ask(queries).at()], ['what was seen', 'raw at']);
    back();
    assert.equal(kernel.ask(queries).find(), 'raw find');
});

test('a kernel is one agent\'s: a bot that has one is not given a second agent', () => {
    const slot = storer();
    const bot = Object.assign(new EventEmitter(), { game: { dimension: 'overworld' } });
    // A helper handed the bot by itself makes it a kernel, for an agent made up for the occasion.
    answer(bot, slot, 'a stub');
    const agent = { name: 'andy', bot, prompter: { profile: { name: 'andy' } } };
    // A module set up through that kernel would be handed the made-up agent, and read no profile.
    assert.throws(() => runAlone({ name: 'farming', setup() {} }, agent), /This bot already has a kernel, made for another agent object/);
    assert.equal(kernelOf(agent), null);

    // The agent first, and a helper handed its bot attaches to the agent's kernel.
    const other = { name: 'steve', bot: new EventEmitter(), prompter: { profile: { name: 'steve' } } };
    let handed = null;
    runAlone({ name: 'farming', setup: ctx => { handed = ctx; } }, other);
    answer(other.bot, slot, 'a stub');
    assert.equal(kernelOf(other.bot), kernelOf(other));
    assert.equal(ask(other, slot), 'a stub');
    assert.equal(handed.agent, other);
    assert.equal(handed.profile.name, 'steve');
});
