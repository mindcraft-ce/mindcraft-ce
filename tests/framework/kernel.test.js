// The kernel with no bot and no game: modules, their order, lifetimes, the end, and the listing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createKernel, kernelOf, defineModule, defineSlot, LIFETIMES } from '../../src/agent/framework/index.js';

const quiet = { log() {}, warn() {}, error() {} };
/** A module that writes what happens to it into `seen`. */
const noting = (name, seen, more = {}) => ({ name, setup: () => { seen.push(`${name} setup`); }, ...more });

test('modules are set up in the order they are listed, and only the enabled ones', () => {
    const seen = [];
    const kernel = createKernel({ config: { b: false, c: true }, profile: { who: 'andy' } });
    kernel.load([
        noting('a', seen),
        noting('b', seen, { enabled: config => config.b }),
        noting('c', seen, { enabled: (config, profile) => config.c && profile.who === 'andy' }),
    ]);
    assert.deepEqual(seen, ['a setup', 'c setup']);
    assert.deepEqual(kernel.modules.map(module => [module.name, module.on]), [['a', true], ['b', false], ['c', true]]);
});

test('a module is handed the agent, its bot, the settings, the profile and its own options', () => {
    const agent = { name: 'andy', bot: { id: 1 } };
    const config = { key: 1 };
    const profile = { name: 'andy' };
    let ctx = null;
    const kernel = createKernel({ agent, config, profile });
    kernel.load([{ name: 'one', setup: given => { ctx = given; return 'handle'; } }], { options: { one: { dir: '/tmp/x' } } });
    assert.equal(ctx.name, 'one');
    assert.equal(ctx.agent, agent);
    assert.equal(ctx.bot, agent.bot);
    assert.equal(ctx.config, config);
    assert.equal(ctx.profile, profile);
    assert.deepEqual(ctx.options, { dir: '/tmp/x' });
    assert.equal(kernel.module('one').handle, 'handle');
    assert.equal(kernel.module('none'), null);
});

test('a module handed settings of its own is enabled by them and sees them, and the others do not', () => {
    const seen = {};
    const kernel = createKernel({ config: { greeter: false } });
    const greeter = name => ({ name, enabled: config => config.greeter, setup: ctx => { seen[name] = ctx.config; } });
    const own = { greeter: true };
    kernel.add(greeter('first'), { config: own, dir: '/tmp/x' });
    kernel.add(greeter('second'));
    assert.deepEqual(seen, { first: own });
    assert.equal(kernel.module('second').on, false);
});

test('a setup that throws stops the load, names the module, and undoes what it had attached', () => {
    const seen = [];
    const kernel = createKernel();
    assert.throws(() => kernel.load([
        noting('first', seen),
        { name: 'broken', setup: ctx => { ctx.own(() => seen.push('broken undone')); throw new Error('no furnace'); } },
        noting('never', seen),
    ]), error => {
        assert.match(error.message, /Module "broken" failed to set up: no furnace/);
        assert.equal(error.module, 'broken');
        assert.equal(error.cause.message, 'no furnace');
        return true;
    });
    assert.deepEqual(seen, ['first setup', 'broken undone']);
    // None of the load stays: the kernel is as it was, and the same load can be tried again.
    assert.deepEqual(kernel.modules, []);
    kernel.load([noting('first', seen), noting('broken', seen)]);
    assert.deepEqual(kernel.modules.map(module => [module.name, module.on]), [['first', true], ['broken', true]]);
});

test('a module whose setup threw is forgotten, and can be added again', () => {
    const kernel = createKernel();
    let book = false;
    const reader = { name: 'reader', setup: ctx => { ctx.own(() => {}); if (!book) throw new Error('no book'); return 'reading'; } };
    assert.throws(() => kernel.add(reader), /Module "reader" failed to set up: no book/);
    assert.equal(kernel.module('reader'), null);
    book = true;
    assert.equal(kernel.add(reader).handle, 'reading');
});

test('modules loaded together on a bot already in the world are all set up or none is', () => {
    const seen = [];
    const kernel = createKernel();
    kernel.enter('spawn');
    const first = { name: 'first', setup: ctx => {
        ctx.own(() => seen.push('first undone'));
        ctx.at('spawn', () => seen.push('first told of the spawn'));
    } };
    const second = fails => ({ name: 'second', setup: ctx => ctx.at('spawn', () => { if (fails) throw new Error('no map'); seen.push('second told of the spawn'); }) });
    // The first was set up and waited to be told of the spawn with the second, which failed there.
    assert.throws(() => kernel.load([first, second(true)]), /Module "second" failed at "spawn": no map/);
    assert.deepEqual(seen, ['first told of the spawn', 'first undone']);
    assert.deepEqual(kernel.modules, []);
    seen.length = 0;
    assert.throws(() => kernel.load([first, { name: 'second', setup() { throw new Error('no map'); } }]), /Module "second" failed to set up: no map/);
    assert.deepEqual(seen, ['first undone'], 'one never told of the spawn is not left on');
    seen.length = 0;
    kernel.load([first, second(false)]);
    assert.deepEqual(seen, ['first told of the spawn', 'second told of the spawn']);
});

test('a module taken off the agent has everything of its own undone, and can be added again', () => {
    const seen = [];
    const kernel = createKernel();
    let stop = null;
    const guard = { name: 'guard', setup: ctx => {
        ctx.own(() => seen.push('guard undone'));
        ctx.at('spawn', () => seen.push('guard spawn'));
        stop = ctx.stop;
    } };
    kernel.load([{ name: 'first', setup: ctx => ctx.at('spawn', () => seen.push('first spawn')) }, guard,
        { name: 'last', setup: ctx => ctx.at('spawn', () => seen.push('last spawn')) }]);
    assert.equal(stop(), true);
    assert.equal(kernel.remove('guard'), false);
    assert.equal(kernel.module('guard'), null);
    kernel.enter('spawn');
    assert.deepEqual(seen, ['guard undone', 'first spawn', 'last spawn']);
    // Added again it comes last: the order is the order modules were added in.
    kernel.add(guard);
    assert.deepEqual(seen.slice(3), ['guard spawn']);
    assert.deepEqual(kernel.modules.map(module => module.name), ['first', 'last', 'guard']);
});

test('a setup may not be async, and two modules may not share a name', () => {
    const kernel = createKernel();
    assert.throws(() => kernel.add({ name: 'slow', setup: async () => {} }), /Module "slow" failed to set up: setup\(ctx\) returned a promise/);
    kernel.add({ name: 'twin', setup() {} });
    assert.throws(() => kernel.add({ name: 'twin', setup() {} }), /Two modules are called "twin"/);
});

test('a manifest is checked when it is defined', () => {
    assert.throws(() => defineModule(null), /a module is an object/);
    assert.throws(() => defineModule({ name: 'Bad Name', setup() {} }), /a module's name is lower case/);
    assert.throws(() => defineModule({ name: 'x' }), /module "x" needs a setup\(ctx\) function/);
    assert.throws(() => defineModule({ name: 'x', setup() {}, enable: () => true }), /module "x" has "enable", which no module has/);
    assert.throws(() => defineModule({ name: 'x', setup() {}, enabled: true }), /enabled is a function/);
    const manifest = defineModule({ name: 'fine', about: 'does a thing', enabled: () => true, setup() {} });
    assert.ok(Object.isFrozen(manifest));
    assert.equal(defineModule(manifest), manifest);
});

test('a lifetime calls its handlers in the modules\' order, whatever order they attached in', () => {
    const seen = [];
    const kernel = createKernel();
    let late = null;
    kernel.load([
        { name: 'a', setup: ctx => { late = ctx; } },
        { name: 'b', setup: ctx => ctx.at('spawn', () => seen.push('b')) },
        { name: 'c', setup: ctx => { ctx.at('spawn', () => seen.push('c1')); ctx.at('spawn', () => seen.push('c2')); } },
    ]);
    // a attaches after b and c did, and still runs first: the list decides, not the moment.
    late.at('spawn', () => seen.push('a'));
    assert.equal(kernel.enter('spawn'), true);
    assert.deepEqual(seen, ['a', 'b', 'c1', 'c2']);
});

test('a lifetime that comes once is taken once; one that repeats undoes the time before, last module first', () => {
    const seen = [];
    const kernel = createKernel();
    const both = name => ctx => {
        ctx.at('firstSpawn', () => seen.push(`${name} first`));
        ctx.at('spawn', life => { seen.push(`${name} spawn`); life.own(() => seen.push(`${name} undone`)); });
    };
    kernel.load([{ name: 'a', setup: both('a') }, { name: 'b', setup: both('b') }]);
    assert.equal(kernel.enter('firstSpawn'), true);
    kernel.enter('spawn');
    assert.equal(kernel.enter('firstSpawn'), false);
    kernel.enter('spawn');
    assert.deepEqual(seen, ['a first', 'b first', 'a spawn', 'b spawn', 'b undone', 'a undone', 'a spawn', 'b spawn']);
    assert.equal(kernel.entered('spawn'), true);
    assert.equal(kernel.entered('scope'), false);
});

test('a handler attached after its lifetime came is called at once, with what the lifetime came with', () => {
    const seen = [];
    const kernel = createKernel();
    kernel.enter('scope', 'world:1/overworld');
    kernel.add({ name: 'late', setup: ctx => ctx.at('scope', (life, scope) => seen.push(scope)) });
    assert.deepEqual(seen, ['world:1/overworld']);
    kernel.enter('scope', 'world:1/the_nether');
    assert.deepEqual(seen, ['world:1/overworld', 'world:1/the_nether']);
});

test('modules loaded together on a bot already in the world are all set up before any is told of it', () => {
    const kernel = createKernel();
    kernel.enter('firstSpawn');
    kernel.enter('scope', 'overworld');
    kernel.enter('spawn');
    const seen = [];
    const told = name => ({ name, setup: ctx => {
        seen.push(`${name} set up`);
        // Attached out of order: the lifetimes' own order, then the modules', says when each is called.
        ctx.at('spawn', () => seen.push(`${name} spawn`));
        ctx.at('scope', (life, scope) => seen.push(`${name} scope ${scope}`));
    } });
    kernel.load([told('first'), told('second')]);
    assert.deepEqual(seen, ['first set up', 'second set up', 'first scope overworld', 'second scope overworld', 'first spawn', 'second spawn']);
    // One added alone afterwards is told at once, as before.
    kernel.add(told('late'));
    assert.deepEqual(seen.slice(6), ['late set up', 'late spawn', 'late scope overworld']);
});

test('a slot answered inside a lifetime is answered for that stretch, and the next round answers afresh', () => {
    const NOW = defineSlot({ name: 'now_in_view', about: 'What the stretch holds' });
    const kernel = createKernel();
    kernel.add({ name: 'eyes', setup: ctx => { ctx.at('scope', (life, scope) => life.provide(NOW, `eyes on ${scope}`)); } });
    assert.equal(kernel.ask(NOW), null);
    kernel.enter('scope', 'overworld');
    assert.equal(kernel.ask(NOW), 'eyes on overworld');
    kernel.enter('scope', 'the_nether');
    assert.equal(kernel.ask(NOW), 'eyes on the_nether');
});

test('what is attached inside a lifetime lives as long as that stretch: handlers, timers and listeners', t => {
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    const seen = [];
    const emitter = new EventEmitter();
    const kernel = createKernel();
    kernel.add({ name: 'm', setup: ctx => ctx.at('scope', (life, scope) => {
        life.at('spawn', () => seen.push(`spawn in ${scope}`));
        life.every(100, () => seen.push(`tick in ${scope}`));
        life.after(250, () => seen.push(`once in ${scope}`));
        life.listen(emitter, 'hit', () => seen.push(`hit in ${scope}`));
    }) });
    kernel.enter('scope', 'overworld');
    kernel.enter('spawn');
    t.mock.timers.tick(100);
    emitter.emit('hit');
    kernel.enter('scope', 'nether');
    kernel.enter('spawn');
    t.mock.timers.tick(300);
    emitter.emit('hit');
    assert.deepEqual(seen, ['spawn in overworld', 'tick in overworld', 'hit in overworld', 'spawn in nether',
        'tick in nether', 'tick in nether', 'once in nether', 'tick in nether', 'hit in nether']);
    kernel.dispose();
    t.mock.timers.tick(1000);
    emitter.emit('hit');
    assert.equal(seen.length, 9);
    assert.equal(emitter.listenerCount('hit'), 0);
});

test('a lifetime handler that throws stops the round with the module named; one that rejects is reported', async () => {
    const failures = [];
    const kernel = createKernel({ onFailure: error => failures.push(error.message) });
    kernel.load([
        { name: 'sync', setup: ctx => ctx.at('plugins', () => { throw new Error('no dig'); }) },
        { name: 'async', setup: ctx => ctx.at('spawn', () => Promise.reject(new Error('no perms'))) },
    ]);
    assert.throws(() => kernel.enter('plugins'), /Module "sync" failed at "plugins": no dig/);
    kernel.enter('spawn');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(failures, ['Module "async" failed at "spawn": no perms']);
});

test('an unknown lifetime is refused, and "end" is not entered like the others', () => {
    const kernel = createKernel();
    assert.throws(() => kernel.add({ name: 'm', setup: ctx => ctx.at('respawn', () => {}) }), /Module "m" failed to set up: .*no lifetime is called "respawn"/);
    assert.throws(() => kernel.enter('end'), /not a lifetime that can be entered/);
    assert.throws(() => kernel.enter('nope'), /not a lifetime that can be entered/);
    assert.deepEqual(Object.keys(LIFETIMES), ['plugins', 'firstSpawn', 'scope', 'spawn', 'end']);
});

test('the end calls every handler at once, in order, and waits for the slow ones', async () => {
    const seen = [];
    const kernel = createKernel({ log: quiet });
    kernel.load([
        { name: 'a', setup: ctx => ctx.at('end', async () => { await new Promise(resolve => setTimeout(resolve, 20)); seen.push('a saved'); }) },
        { name: 'b', setup: ctx => ctx.at('end', () => { seen.push('b saved'); }) },
    ]);
    const ending = kernel.end();
    // What can be done at once is done before end() returns: an exit that cannot wait still gets it.
    assert.deepEqual(seen, ['b saved']);
    assert.equal(kernel.end(), ending);
    assert.deepEqual(await ending, { late: [] });
    assert.deepEqual(seen, ['b saved', 'a saved']);
    // Nothing more happens to an agent that is ending.
    assert.equal(kernel.enter('spawn'), false);
    assert.throws(() => kernel.add({ name: 'c', setup() {} }), /cannot be added to an agent that is ending/);
});

test('the end gives up at the deadline and says who was late; a handler that fails does not stop the others', async () => {
    const said = [];
    const seen = [];
    const kernel = createKernel({ log: { ...quiet, warn: line => said.push(line), error: line => said.push(line) } });
    kernel.load([
        { name: 'stuck', setup: ctx => ctx.at('end', () => new Promise(() => {})) },
        { name: 'throws', setup: ctx => ctx.at('end', () => { throw new Error('disk full'); }) },
        { name: 'rejects', setup: ctx => ctx.at('end', () => Promise.reject(new Error('no folder'))) },
        { name: 'fine', setup: ctx => ctx.at('end', () => { seen.push('fine saved'); }) },
    ]);
    assert.deepEqual(await kernel.end({ deadlineMs: 30 }), { late: ['stuck'] });
    assert.deepEqual(seen, ['fine saved']);
    assert.deepEqual(said, [
        '[framework] Module "throws" failed at "end": disk full',
        '[framework] Module "rejects" failed at "end": no folder',
        '[framework] Not finished 30 ms after the end was called: stuck',
    ]);
});

test('the kernel is found from the agent and from a bot bound to it, and from nothing else', () => {
    const agent = { name: 'andy' };
    const bot = {};
    const kernel = createKernel({ agent });
    assert.equal(kernelOf(agent), kernel);
    assert.equal(kernelOf(bot), null);
    kernel.bind(bot);
    assert.equal(kernelOf(bot), kernel);
    assert.equal(kernelOf(null), null);
    assert.equal(kernelOf({}), null);
    // Nothing on the agent or the bot leads to it.
    assert.deepEqual(Object.getOwnPropertyNames(bot), []);
    assert.deepEqual(Object.getOwnPropertyNames(agent), ['name']);
    kernel.dispose();
    assert.equal(kernelOf(agent), null);
    assert.equal(kernelOf(bot), null);
});

test('the listing reads the same for the same setup', () => {
    const make = () => createKernel({ config: { off: false } }).load([
        { name: 'guard', setup: ctx => { ctx.at('plugins', () => {}); ctx.at('spawn', () => {}); } },
        { name: 'sleeper', enabled: config => config.off, setup() {} },
        { name: 'memory', setup: ctx => { ctx.at('spawn', () => {}); ctx.at('end', () => {}); } },
    ]);
    const text = make().describe();
    assert.equal(text, make().describe());
    assert.equal(text, [
        '# Modules, in order',
        'guard       on',
        'sleeper     off',
        'memory      on',
        '',
        '# Lifetimes',
        'plugins     guard',
        'firstSpawn  -',
        'scope       -',
        'spawn       guard, memory',
        'end         memory',
        '',
        '# Slots, by name, with who provides each',
        '-',
        '',
        '# Pipelines, by name: who intercepts each, outermost first, then who observes it',
        '-',
        '',
    ].join('\n'));
});

test('a module whose "enabled" throws stops the load with its name, and is not left on the list', () => {
    const kernel = createKernel();
    assert.throws(() => kernel.add({ name: 'broken', enabled: config => config.missing.key, setup() {} }),
        /Module "broken" failed to say whether it is on: Cannot read properties of undefined/);
    assert.deepEqual(kernel.modules, []);
});

test('a new scope first ends the spawn stretch of the old one, the newest things first', () => {
    const seen = [];
    const kernel = createKernel();
    kernel.load([{ name: 'a', setup: ctx => {
        ctx.at('scope', (life, name) => { seen.push(`scope ${name}`); life.own(() => seen.push(`undo scope ${name}`)); });
        ctx.at('spawn', life => { seen.push('spawn'); life.own(() => seen.push('undo spawn')); });
    } }]);
    kernel.enter('scope', 'overworld');
    kernel.enter('spawn');
    seen.length = 0;
    kernel.enter('scope', 'nether');
    kernel.enter('spawn');
    assert.deepEqual(seen, ['undo spawn', 'undo scope overworld', 'scope nether', 'spawn']);
});

test('a lifetime that comes again from inside its own handler leaves one stretch of each handler, not two', () => {
    const bot = new EventEmitter();
    const kernel = createKernel();
    let again = true;
    kernel.load([
        { name: 'a', setup: ctx => ctx.at('spawn', () => { if (again) { again = false; kernel.enter('spawn'); } }) },
        { name: 'b', setup: ctx => ctx.at('spawn', life => life.listen(bot, 'time', () => {})) },
    ]);
    kernel.enter('spawn');
    assert.equal(bot.listenerCount('time'), 1);
    kernel.dispose();
    assert.equal(bot.listenerCount('time'), 0);
});

test('modules loaded together late are told lifetime by lifetime, a handler attached inside a handler included', () => {
    const seen = [];
    const nesting = name => ({ name, setup: ctx => ctx.at('scope', life => { seen.push(`${name} scope`); life.at('spawn', () => seen.push(`${name} spawn`)); }) });
    const early = createKernel();
    early.load([nesting('a'), nesting('b')]);
    early.enter('scope', 'overworld');
    early.enter('spawn');
    const atAStart = [...seen];
    seen.length = 0;
    const late = createKernel();
    late.enter('scope', 'overworld');
    late.enter('spawn');
    late.load([nesting('a'), nesting('b')]);
    assert.deepEqual(atAStart, ['a scope', 'b scope', 'a spawn', 'b spawn']);
    assert.deepEqual(seen, atAStart, 'the same order as at a real start');
});

test('the end is gone through once, even when a handler reaches it again, and takes no module after', async () => {
    const seen = [];
    const kernel = createKernel({ log: quiet });
    let inner = null;
    kernel.load([
        { name: 'a', setup: ctx => ctx.at('end', () => { seen.push('a end'); inner = kernel.end(); }) },
        { name: 'b', setup: ctx => ctx.at('end', () => {
            seen.push('b end');
            assert.throws(() => kernel.add(noting('late', seen)), /cannot be added to an agent that is ending/);
            assert.equal(kernel.enter('spawn'), false);
        }) },
    ]);
    const outer = kernel.end();
    assert.equal(inner, outer);
    assert.deepEqual(await outer, { late: [] });
    assert.deepEqual(seen, ['a end', 'b end']);
});

test('a module\'s lists are its own: those it was described with can still be changed', () => {
    const settings = ['one'], shares = ['thing.js'];
    const module = defineModule({ name: 'lists', settings, shares, setup() {} });
    settings.push('two');
    shares.push('other.js');
    assert.deepEqual([module.settings, module.shares], [['one'], ['thing.js']]);
    assert.ok(Object.isFrozen(module.settings));
});
