// Modules set up afresh while the agent runs, for settings that changed: which ones a change reaches, and how they are
// put back in their place.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createKernel, defineModule, definePipeline, defineSlot } from '../../src/agent/framework/index.js';

const quiet = { log() {}, warn() {}, error() {} };
const names = kernel => kernel.modules.filter(module => module.on).map(module => module.name);

test('a change reaches the modules that name the setting, the ones it switches, and whoever follows one of those', () => {
    const config = { farming: true, rules: 'strict', extra: false };
    const kernel = createKernel({ config });
    kernel.load([
        { name: 'memory', settings: ['memory'], follows: ['rules'], setup() {} },
        { name: 'rules', settings: ['rules'], follows: ['memory'], setup() {} },
        { name: 'farming', settings: ['farming'], enabled: given => given.farming, setup() {} },
        { name: 'extra', enabled: given => given.extra, setup() {} },
        { name: 'watcher', follows: ['farming'], setup() {} },
    ]);
    assert.deepEqual(kernel.affectedBy(['chat']), []);
    assert.deepEqual(kernel.affectedBy(['farming']), ['farming', 'watcher']);
    assert.deepEqual(kernel.affectedBy(['rules']), ['memory', 'rules'], 'two that follow each other go together');
    config.extra = true;
    assert.deepEqual(kernel.affectedBy(['chat']), ['extra'], 'a module that names no settings is reached when its answer to "enabled" changes');
});

test('renewed modules are undone last first, set up again in their places, and see the settings as they are', () => {
    const seen = [];
    const config = { b: 1 };
    const kernel = createKernel({ config });
    const noting = name => ({ name, setup: ctx => { seen.push(`${name} ${ctx.config.b}`); ctx.own(() => seen.push(`${name} undone`)); return { b: ctx.config.b }; } });
    kernel.load([noting('a'), noting('b'), noting('c'), noting('d')]);
    seen.length = 0;
    config.b = 2;
    kernel.renew(['d', 'b']);
    assert.deepEqual(seen, ['d undone', 'b undone', 'b 2', 'd 2']);
    assert.deepEqual(names(kernel), ['a', 'b', 'c', 'd']);
    assert.deepEqual(kernel.module('b').handle, { b: 2 });
    assert.deepEqual(kernel.module('a').handle, { b: 1 }, 'the others are left alone');
});

test('a renewed module keeps its own options, and its place in a pipeline', async () => {
    const WORDS = definePipeline({ name: 'words', about: 'what is said', bands: ['say'] });
    const kernel = createKernel();
    const adds = name => ({ name, setup: ctx => ctx.intercept(WORDS, 'say', (next, text) => next(`${text}${ctx.options.mark}`)) });
    kernel.load([adds('first'), adds('second')], { options: { first: { mark: '1' }, second: { mark: '2' } } });
    kernel.renew(['first']);
    assert.equal(await kernel.run(WORDS, text => text, ''), '12');
});

test('a module is switched on in its place in the order, and off again', () => {
    const config = { b: false };
    const kernel = createKernel({ config });
    const listing = () => kernel.describe();
    kernel.load([{ name: 'a', setup() {} }, { name: 'b', enabled: given => given.b, setup() {} }, { name: 'c', setup() {} }]);
    const off = listing();
    config.b = true;
    kernel.renew(['b']);
    assert.deepEqual(names(kernel), ['a', 'b', 'c']);
    config.b = false;
    kernel.renew(['b']);
    assert.equal(listing(), off);
});

test('on a bot in the world, renewed modules are all set up before any is told of it', () => {
    const seen = [];
    const RULES = defineSlot({ name: 'rules_in_force', about: 'the rules' });
    const kernel = createKernel();
    kernel.enter('firstSpawn');
    kernel.enter('spawn');
    kernel.load([
        { name: 'asks', setup: ctx => ctx.at('firstSpawn', () => seen.push(ctx.ask(RULES))) },
        { name: 'answers', setup: ctx => ctx.provide(RULES, 'strict') },
    ]);
    seen.length = 0;
    kernel.renew(['asks', 'answers']);
    assert.deepEqual(seen, ['strict']);
});

test('when one can\'t be set up none of them is on, each keeps its place, and the same call can be made again', () => {
    const config = { good: true };
    const seen = [];
    const kernel = createKernel({ config, log: quiet });
    kernel.load([
        { name: 'a', setup: ctx => { ctx.own(() => seen.push('a undone')); } },
        { name: 'b', setup: ctx => { if (!ctx.config.good) throw new Error('unknown rule'); } },
        { name: 'c', setup() {} },
    ]);
    config.good = false;
    assert.throws(() => kernel.renew(['a', 'b']), /Module "b" failed to set up: unknown rule/);
    assert.deepEqual(seen, ['a undone', 'a undone']);
    assert.deepEqual(names(kernel), ['c']);
    config.good = true;
    kernel.renew(['a', 'b']);
    assert.deepEqual(names(kernel), ['a', 'b', 'c']);
});

test('settings a module can\'t go by are found as a change is weighed, before anything is undone', () => {
    const config = { rules: 'strict' };
    const kernel = createKernel({ config });
    const enabled = given => { if (given.rules === 'fly') throw new Error('unknown rule: fly'); return true; };
    kernel.load([{ name: 'rules', settings: ['rules'], enabled, setup() {} }]);
    config.rules = 'fly';
    assert.throws(() => kernel.affectedBy(['rules']), /unknown rule: fly/);
    assert.deepEqual(names(kernel), ['rules']);
});

test('what a module reads and follows is said as lists of names', () => {
    const module = more => ({ name: 'x', setup() {}, ...more });
    assert.throws(() => defineModule(module({ settings: 'farming' })), /settings is a list of names/);
    assert.throws(() => defineModule(module({ follows: [1] })), /follows is a list of names/);
    const manifest = defineModule(module({ settings: ['farming'], follows: ['y'] }));
    assert.ok(Object.isFrozen(manifest.settings) && Object.isFrozen(manifest.follows));
});
