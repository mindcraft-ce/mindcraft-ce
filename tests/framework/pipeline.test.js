// Pipelines: something done, that modules stand in the way of, in an order nobody's timing decides.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createKernel, definePipeline, Refusal, run } from '../../src/agent/framework/index.js';

const dig = (more = {}) => definePipeline({ name: 'dig', about: 'Breaks a block', bands: ['guard', 'aim'], ...more });
/** An interceptor that notes its name on the way in and on the way out. */
const noting = (seen, name) => async (next, ...args) => {
    seen.push(`${name} in`);
    const result = await next(...args);
    seen.push(`${name} out`);
    return result;
};

test('a pipeline is checked when it is defined', () => {
    assert.throws(() => definePipeline({ name: 'Dig', about: 'x', bands: ['a'] }), /a pipeline's name is lower case/);
    assert.throws(() => definePipeline({ name: 'dig', bands: ['a'] }), /pipeline "dig" needs a line that says what is done/);
    assert.throws(() => definePipeline({ name: 'dig', about: 'x' }), /pipeline "dig" needs its bands/);
    assert.throws(() => definePipeline({ name: 'dig', about: 'x', bands: [] }), /needs its bands/);
    assert.throws(() => definePipeline({ name: 'dig', about: 'x', bands: ['a', 'a'] }), /each different/);
    assert.throws(() => definePipeline({ name: 'dig', about: 'x', bands: ['a'], refused: false }), /refused is a function/);
    assert.throws(() => definePipeline({ name: 'dig', about: 'x', bands: ['a'], method: { name: 'dig' } }), /method is \{ of/);
    assert.throws(() => definePipeline({ name: 'dig', about: 'x', bands: ['a'], order: 1 }), /has "order", which no pipeline has/);
    const point = dig();
    assert.ok(Object.isFrozen(point) && Object.isFrozen(point.bands));
    assert.deepEqual({ ...point }, { kind: 'pipeline', name: 'dig', about: 'Breaks a block', bands: ['guard', 'aim'], sync: false, refused: null, method: null });
});

test('with no kernel, and with nothing attached, a run is the base alone', async () => {
    const point = dig();
    const base = block => Promise.resolve(`dug ${block}`);
    assert.equal(await run({}, point, base, 'stone'), 'dug stone');
    const kernel = createKernel({ agent: {} });
    assert.equal(await kernel.run(point, base, 'stone'), 'dug stone');
});

test('the bands decide the order, then the modules\' order: never the moment something was attached', async () => {
    const point = dig();
    const seen = [];
    const agent = {};
    const kernel = createKernel({ agent });
    kernel.load([
        // The first module attaches to the inner band first, and to the outer one only at its spawn.
        { name: 'fair', setup: ctx => { ctx.intercept(point, 'aim', noting(seen, 'fair aim')); ctx.at('spawn', life => life.intercept(point, 'guard', noting(seen, 'fair guard'))); } },
        { name: 'neighbor', setup: ctx => ctx.intercept(point, 'guard', noting(seen, 'neighbor guard')) },
    ]);
    kernel.enter('spawn');
    const base = block => { seen.push(`dig ${block}`); return Promise.resolve('done'); };
    assert.equal(await run(agent, point, base, 'stone'), 'done');
    const order = ['fair guard in', 'neighbor guard in', 'fair aim in', 'dig stone', 'fair aim out', 'neighbor guard out', 'fair guard out'];
    assert.deepEqual(seen, order);

    // A respawn takes the first module's guard off and puts it on again: it is back where it was.
    seen.length = 0;
    kernel.enter('spawn');
    await run(agent, point, base, 'stone');
    assert.deepEqual(seen, order);
});

test('an interceptor changes what goes in and what comes out, and may run the rest more than once', async () => {
    const point = definePipeline({ name: 'look', about: 'Turns the head', bands: ['pace', 'aim'] });
    const kernel = createKernel({ agent: {} });
    const steps = [];
    kernel.add({ name: 'fair', setup(ctx) {
        // A turn made in two steps, each one the rest of the pipeline.
        ctx.intercept(point, 'pace', async (next, yaw) => { await next(yaw / 2); return await next(yaw); });
        ctx.intercept(point, 'aim', (next, yaw) => next(yaw + 1));
    } });
    const result = await kernel.run(point, yaw => { steps.push(yaw); return Promise.resolve(`facing ${yaw}`); }, 10);
    assert.deepEqual(steps, [6, 11]);
    assert.equal(result, 'facing 11');
});

test('a refusal is thrown to the caller, or is what the pipeline\'s owner says a refused call gives', async () => {
    const thrown = dig();
    const dropped = definePipeline({ name: 'chat', about: 'Says something', bands: ['filter'], sync: true, refused: (refusal, message) => `dropped "${message}": ${refusal.message}` });
    const kernel = createKernel({ agent: {} });
    let reached = 0;
    kernel.add({ name: 'fair', setup(ctx) {
        ctx.intercept(thrown, 'guard', () => { throw new Refusal('too far away', { code: 'reach' }); });
        ctx.intercept(dropped, 'filter', (next, message) => { if (message.startsWith('/')) throw new Refusal('no slash commands'); return next(message); });
    } });
    await assert.rejects(kernel.run(thrown, () => { reached++; return Promise.resolve(); }, 'stone'), error => error instanceof Refusal && error.code === 'reach' && /too far away/.test(error.message));
    assert.equal(reached, 0, 'a refused call never reaches the base');
    const say = message => `said ${message}`;
    assert.equal(kernel.run(dropped, say, '/kill'), 'dropped "/kill": no slash commands');
    assert.equal(kernel.run(dropped, say, 'hello'), 'said hello', 'a call that is not refused goes through');
});

test('where refusals have a shape, an interceptor outside the one that refused sees the shape, as the caller does', async () => {
    const blocked = refusal => ({ status: 'blocked', text: refusal.message });
    const action = definePipeline({ name: 'action', about: 'Runs an action', bands: ['news', 'guard'], refused: blocked });
    const kernel = createKernel({ agent: {} });
    const told = [];
    kernel.load([
        { name: 'fair', setup: ctx => ctx.intercept(action, 'guard', () => { throw new Refusal('the bot is an operator'); }) },
        { name: 'smelting', setup: ctx => ctx.intercept(action, 'news', async next => { const result = await next(); return { ...result, text: `${result.text} Your iron is ready.` }; }) },
        { name: 'memory', setup: ctx => ctx.observe(action, ({ outcome, result }) => told.push([outcome, result.status])) },
    ]);
    assert.deepEqual(await kernel.run(action, () => Promise.resolve({ status: 'ok', text: 'Done.' })), { status: 'blocked', text: 'the bot is an operator Your iron is ready.' });
    assert.deepEqual(told, [['done', 'blocked']], 'an observer is told what the caller got');
});

test('a sync pipeline answers at once and throws at once', () => {
    const sync = definePipeline({ name: 'control', about: 'Holds a key', bands: ['steer'], sync: true });
    const kernel = createKernel({ agent: {} });
    kernel.add({ name: 'fair', setup(ctx) {
        ctx.intercept(sync, 'steer', (next, key) => { if (key === 'bad') throw new Error('no such key'); return next(key); });
    } });
    assert.equal(kernel.run(sync, key => `held ${key}`, 'jump'), 'held jump');
    assert.throws(() => kernel.run(sync, key => key, 'bad'), /no such key/);
});

test('an interceptor that throws before it awaits anything still rejects, on an async pipeline', async () => {
    const point = dig();
    const kernel = createKernel({ agent: {} });
    kernel.add({ name: 'fair', setup: ctx => ctx.intercept(point, 'guard', () => { throw new Error('thrown at once'); }) });
    const answer = kernel.run(point, () => Promise.resolve('dug'));
    assert.equal(typeof answer.then, 'function');
    await assert.rejects(answer, /thrown at once/);
});

test('an observer is told how each call ended, cannot change it, and one that throws stops nothing', async () => {
    const point = dig();
    const errors = [];
    const kernel = createKernel({ agent: {}, log: { error: (...args) => errors.push(args.join(' ')), warn() {} } });
    const told = [];
    let refuse = false;
    kernel.load([
        { name: 'broken', setup: ctx => ctx.observe(point, () => { throw new Error('observer broke'); }) },
        { name: 'memory', setup: ctx => ctx.observe(point, ({ outcome, args, result, error }) => { told.push([outcome, args[0], result ?? error?.message]); return 'ignored'; }) },
        { name: 'fair', setup: ctx => ctx.intercept(point, 'guard', (next, block) => { if (refuse) throw new Refusal('not yours'); return next(block); }) },
    ]);
    const base = block => (block === 'bedrock' ? Promise.reject(new Error('cannot be dug')) : Promise.resolve(`dug ${block}`));
    assert.equal(await kernel.run(point, base, 'stone'), 'dug stone');
    await assert.rejects(kernel.run(point, base, 'bedrock'), /cannot be dug/);
    refuse = true;
    await assert.rejects(kernel.run(point, base, 'door'), /not yours/);
    assert.deepEqual(told, [['done', 'stone', 'dug stone'], ['threw', 'bedrock', 'cannot be dug'], ['refused', 'door', 'not yours']]);
    assert.equal(errors.length, 3);
    assert.match(errors[0], /"broken" failed watching "dig"/);
});

test('a pipeline with a method wraps it once, at the lifetime the method is there from, over what it is then', async () => {
    const seen = [];
    const bot = {};
    const point = dig({ method: { of: agent => agent.bot, name: 'dig', at: 'firstSpawn' } });
    const kernel = createKernel({ agent: { bot } });
    kernel.load([
        { name: 'fair', setup: ctx => ctx.intercept(point, 'guard', noting(seen, 'fair')) },
        { name: 'neighbor', setup: ctx => ctx.intercept(point, 'guard', noting(seen, 'neighbor')) },
    ]);
    // The method comes with the bot's plugins, and something else wraps it before the first spawn.
    bot.dig = function (block) { seen.push(`dig ${block} as ${this === bot ? 'the bot' : 'something else'}`); return Promise.resolve('dug'); };
    const owned = bot.dig;
    kernel.enter('plugins');
    assert.equal(bot.dig, owned, 'not wrapped before its lifetime');
    kernel.enter('firstSpawn');
    const wrapper = bot.dig;
    assert.notEqual(wrapper, owned);
    assert.equal(await bot.dig('stone'), 'dug');
    assert.deepEqual(seen, ['fair in', 'neighbor in', 'dig stone as the bot', 'neighbor out', 'fair out']);

    // Modules come and go; the wrapper stays the one function.
    kernel.remove('fair');
    kernel.add({ name: 'late', setup: ctx => ctx.intercept(point, 'aim', noting(seen, 'late')) });
    kernel.enter('spawn');
    assert.equal(bot.dig, wrapper);
    seen.length = 0;
    await bot.dig('dirt');
    assert.deepEqual(seen, ['neighbor in', 'late in', 'dig dirt as the bot', 'late out', 'neighbor out']);

    assert.throws(() => kernel.run(point, async () => {}), /runs as a method \(dig\): call the method/);
    kernel.dispose();
    assert.equal(bot.dig, owned, 'the kernel puts the method back when it is disposed of');
});

test('a method that is already there is wrapped at once, and an object without it is left alone', () => {
    const bot = { entity: {}, setControlState: (key, on) => `${key} ${on}` };
    const control = definePipeline({ name: 'control', about: 'Holds a key', bands: ['steer'], sync: true, method: { of: agent => agent.bot, name: 'setControlState', at: 'firstSpawn' } });
    const missing = definePipeline({ name: 'use_on', about: 'Uses an item on a mob', bands: ['guard'], method: { of: agent => agent.bot, name: 'useOn', at: 'firstSpawn' } });
    const modes = definePipeline({ name: 'mode_switch', about: 'Turns a mode on or off', bands: ['lock'], sync: true, refused: () => false, method: { of: agent => agent.bot.modes, name: 'setOn' } });
    bot.modes = { setOn: () => true };
    const kernel = createKernel({ agent: { bot } });
    kernel.enter('plugins');
    kernel.enter('firstSpawn');
    kernel.add({ name: 'fair', setup(ctx) {
        ctx.intercept(control, 'steer', (next, key, on) => next(key, !on));
        ctx.intercept(missing, 'guard', next => next());
        ctx.intercept(modes, 'lock', (next, name, on) => { if (name === 'cheat') throw new Refusal('locked'); return next(name, on); });
    } });
    assert.equal(bot.setControlState('jump', true), 'jump false');
    assert.equal('useOn' in bot, false);
    assert.equal(bot.modes.setOn('cheat', true), false, 'the refusal in the shape its owner gave it');
    assert.equal(bot.modes.setOn('hunting', true), true);
    const repeating = definePipeline({ name: 'respawned', about: 'x', bands: ['a'], method: { of: agent => agent.bot, name: 'x', at: 'spawn' } });
    assert.throws(() => kernel.intercept(repeating, 'a', next => next()), /a method is wrapped once, so not at "spawn"/);
});

test('a mistake in attaching is an error that names the module', () => {
    const point = dig();
    const kernel = createKernel({ agent: {} });
    assert.throws(() => kernel.add({ name: 'fair', setup: ctx => ctx.intercept(point, 'observe', next => next()) }),
        /Module "fair" failed to set up: "fair": pipeline "dig" has no band "observe" \(it has: guard, aim\)/);
    assert.throws(() => kernel.add({ name: 'neighbor', setup: ctx => ctx.intercept(point, 'guard', 'refuse') }), /an interceptor of "dig" is a function/);
    assert.throws(() => kernel.add({ name: 'memory', setup: ctx => ctx.observe(point) }), /an observer of "dig" is a function/);
    const twin = dig();
    assert.throws(() => kernel.intercept(twin, 'guard', next => next()), /Two points are called "dig"/);
});

test('the host intercepts before every module of the band, and takes its interceptor off again', async () => {
    const point = dig();
    const seen = [];
    const kernel = createKernel({ agent: {} });
    kernel.add({ name: 'fair', setup: ctx => ctx.intercept(point, 'guard', noting(seen, 'fair')) });
    const off = kernel.intercept(point, 'guard', noting(seen, 'test'), 'test');
    await kernel.run(point, async () => {});
    assert.deepEqual(seen, ['test in', 'fair in', 'fair out', 'test out']);
    off();
    seen.length = 0;
    await kernel.run(point, async () => {});
    assert.deepEqual(seen, ['fair in', 'fair out']);
});

test('the listing shows who stands where in each pipeline', () => {
    const point = dig();
    const look = definePipeline({ name: 'look', about: 'Turns the head', bands: ['pace'] });
    const idle = definePipeline({ name: 'chat', about: 'Says something', bands: ['filter'], sync: true });
    const kernel = createKernel({ agent: {} });
    kernel.load([
        { name: 'fair', setup(ctx) { ctx.intercept(point, 'aim', next => next()); ctx.intercept(point, 'guard', next => next()); ctx.intercept(look, 'pace', next => next()); } },
        { name: 'neighbor', setup: ctx => ctx.intercept(point, 'guard', next => next()) },
        { name: 'memory', setup: ctx => ctx.observe(point, () => {}) },
    ]);
    kernel.run(idle, () => {});
    const listing = kernel.describe();
    assert.match(listing, /# Pipelines, by name: who intercepts each, outermost first, then who observes it\ndig {3}guard: fair, neighbor; aim: fair; observed by: memory\nlook {2}pace: fair\n$/);
    assert.equal(createKernel().describe().endsWith('# Pipelines, by name: who intercepts each, outermost first, then who observes it\n-\n'), true);
});

test('on an async pipeline every step answers with a promise, whatever the interceptor and the base are', async () => {
    const kernel = createKernel();
    const point = dig();
    const cleaned = [];
    kernel.load([
        // The outer one cleans up after the rest, without a try of its own.
        { name: 'outer', setup: ctx => ctx.intercept(point, 'guard', (next, block) => next(block).finally(() => cleaned.push(block))) },
        // The inner one is not async, and throws before it waits for anything.
        { name: 'inner', setup: ctx => ctx.intercept(point, 'aim', (next, block) => { if (block === 'bedrock') throw new Error('too hard'); return next(block); }) },
    ]);
    await assert.rejects(kernel.run(point, block => Promise.resolve(block), 'bedrock'), /too hard/);
    // A base that is not async either still has a promise for the interceptors over it.
    assert.equal(await kernel.run(point, block => `dug ${block}`, 'stone'), 'dug stone');
    assert.deepEqual(cleaned, ['bedrock', 'stone']);
});

test('an observer whose promise rejects is reported like one that throws, and nothing waits for it', async () => {
    const reported = [];
    const kernel = createKernel({ log: { log() {}, warn() {}, error: (...words) => reported.push(words.join(' ')) } });
    const point = dig();
    kernel.load([{ name: 'slow_watcher', setup: ctx => ctx.observe(point, () => Promise.reject(new Error('lost the log'))) }]);
    assert.equal(await kernel.run(point, block => Promise.resolve(block), 'stone'), 'stone');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reported.length, 1);
    assert.match(reported[0], /"slow_watcher" failed watching "dig": Error: lost the log/);
});

test('a module\'s own interceptors of one band keep their order when one of them is put on again at a respawn', async () => {
    const seen = [];
    const kernel = createKernel();
    const point = dig();
    kernel.load([{ name: 'reach', setup: ctx => {
        // Put on again at every spawn, and written first: it stays outside the one put on once, below.
        ctx.at('spawn', life => life.intercept(point, 'guard', noting(seen, 'each spawn')));
        ctx.intercept(point, 'guard', noting(seen, 'once'));
    } }]);
    const order = async () => { seen.length = 0; await kernel.run(point, async () => {}, 'stone'); return seen.filter(word => word.endsWith(' in')); };
    kernel.enter('spawn');
    assert.deepEqual(await order(), ['each spawn in', 'once in']);
    kernel.enter('spawn');
    assert.deepEqual(await order(), ['each spawn in', 'once in'], 'a respawn changes nothing');
});

test('a pipeline whose method cannot be wrapped is refused every time it is stood in, not only the first', () => {
    const kernel = createKernel({ agent: { bot: {} } });
    const point = definePipeline({ name: 'look', about: 'Turns the head', bands: ['aim'], method: { of: agent => agent.bot, name: 'look', at: 'spawn' } });
    for (const name of ['first', 'second'])
        assert.throws(() => kernel.add({ name, setup: ctx => ctx.intercept(point, 'aim', next => next()) }), /a method is wrapped once, so not at "spawn"/);
});
