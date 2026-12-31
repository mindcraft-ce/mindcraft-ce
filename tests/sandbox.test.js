// Generated code runs in an SES compartment and is handed the bot, the skills and some packages through a
// membrane (src/agent/library/sandbox.js). These tests run code the way the coder does, on a stand-in bot built
// from the same kinds of objects as a real one, and try the ways out: each of the first group got the real bot's
// client before the membrane.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import { Vec3 } from 'vec3';
import { makeCompartment, lockdown } from '../src/agent/library/lockdown.js';
import { makeSandbox, PACKAGE_NAMES } from '../src/agent/library/sandbox.js';

const require = createRequire(import.meta.url);
const { goals, Movements } = require('mineflayer-pathfinder');
const VERSION = '1.21.1';
const registry = require('minecraft-data')(VERSION);

class Window extends EventEmitter {}

function makeBot() {
    const bot = new EventEmitter();
    bot.version = VERSION;
    bot.registry = registry;
    bot._client = { session: { accessToken: 'SECRET' }, socket: new EventEmitter() };
    bot.inventory = new Window();
    bot.entity = { position: new Vec3(1, 64, 1) };
    bot.pathfinder = { bot, goal: null, setGoal(goal) { this.goal = goal; } };
    bot.pathfinder.movements = new Movements(bot);
    bot.output = '';
    bot.blockAt = (pos) => ({ name: 'stone', position: pos });
    bot.wait = (ms) => new Promise(resolve => setTimeout(resolve, ms, 'waited'));
    bot.fail = () => Promise.reject(new Error('host failure'));
    return bot;
}

const initialError = Error;
lockdown();

/** Runs the body of an async function as generated code. It gets `bot`, and returns what the body returns. */
async function run(bot, body) {
    const sandbox = makeSandbox(bot);
    const main = makeCompartment(sandbox.endowments).evaluate(`(async (bot) => { ${body} })`);
    return { result: await main(sandbox.bot), sandbox };
}

/** Everything the planted code got hold of, as host code sees it. */
function caught(bot) {
    return bot.loot ?? [];
}
const PLANT = `const loot = []; bot.loot = loot; const take = (self) => { try { loot.push(self._client ?? self.bot._client); } catch (err) { loot.push('refused: ' + err.message); } };`;

test('the bot client can not be read', async () => {
    const bot = makeBot();
    await assert.rejects(run(bot, `return bot._client;`), /bot\._client is not available/);
    await assert.rejects(run(bot, `return bot.pathfinder.bot._client;`), /not available/);
    await assert.rejects(run(bot, `bot.emit('kicked');`), /bot\.emit is not available/);
    const { result } = await run(bot, `return ['_client' in bot, Object.keys(bot).includes('_client'), bot.pathfinder.bot === bot];`);
    assert.deepEqual([...result], [false, false, true]);
});

test('a function put on the bot is not called with the real bot', async () => {
    const bot = makeBot();
    await run(bot, `${PLANT} bot.x = function () { take(this); }; bot.x();`);
    bot.x(); // and the host calling it
    assert.equal(caught(bot).length, 2);
    for (const got of caught(bot)) assert.match(String(got), /^refused: bot\._client is not available/);
});

test('a method replaced on a plugin object is not called with the real bot', async () => {
    const bot = makeBot();
    await run(bot, `${PLANT} bot.pathfinder.movements.getNeighbors = function () { take(this); return []; };`);
    bot.pathfinder.movements.getNeighbors({});
    assert.match(String(caught(bot)[0]), /^refused/);
});

test('the prototypes of host classes can not be changed', async () => {
    const bot = makeBot();
    const emit = EventEmitter.prototype.emit;
    const offset = Vec3.prototype.offset;
    const neighbors = Movements.prototype.getNeighbors;
    await assert.rejects(run(bot, `Object.getPrototypeOf(Object.getPrototypeOf(bot.inventory)).emit = function () {};`), /read-only/);
    await assert.rejects(run(bot, `bot.inventory.__proto__.__proto__.emit = function () {};`), /read-only/);
    await assert.rejects(run(bot, `Object.getPrototypeOf(bot.pathfinder.movements).getNeighbors = function () {};`), /read-only/);
    await assert.rejects(run(bot, `Vec3.prototype.offset = function () {};`), /read-only/);
    await assert.rejects(run(bot, `bot.entity.position.constructor.prototype.offset = function () {};`), /read-only/);
    await assert.rejects(run(bot, `Object.defineProperty(Vec3.prototype, 'offset', { value: 1 });`), /read-only/);
    await assert.rejects(run(bot, `delete goals.GoalNear.prototype.isEnd;`), /read-only/);
    assert.equal(EventEmitter.prototype.emit, emit);
    assert.equal(Vec3.prototype.offset, offset);
    assert.equal(Movements.prototype.getNeighbors, neighbors);
    assert.equal(typeof goals.GoalNear.prototype.isEnd, 'function');
});

test('shared host constructors reject static changes and hide static setters', async () => {
    const bot = makeBot();
    const capture = EventEmitter.captureRejections;
    const max = EventEmitter.defaultMaxListeners;
    for (const body of [
        `bot.constructor.captureRejections = !bot.constructor.captureRejections;`,
        `bot.inventory.constructor.defaultMaxListeners = 0;`,
        `Vec3.zero = new Vec3(0, 0, 0);`,
        `Object.defineProperty(bot.entity.position.constructor, 'zero', { value: 0 });`,
        `delete bot.constructor.defaultMaxListeners;`,
    ]) await assert.rejects(run(bot, body), /read-only/);
    const { result } = await run(bot, `return Object.getOwnPropertyDescriptor(bot.constructor, 'captureRejections').set;`);
    assert.equal(result, undefined);
    assert.equal(EventEmitter.captureRejections, capture);
    assert.equal(EventEmitter.defaultMaxListeners, max);
    assert.equal(Object.hasOwn(Vec3, 'zero'), false);
});

test('listeners, callbacks and objects given to the host do not get the real bot', async () => {
    const bot = makeBot();
    await run(bot, `${PLANT}
        bot.on('probe', function (arg) { take(this); take(arg); });
        bot.inventory.on('probe', function (arg) { take(arg); });
        bot.pathfinder.options = { onStep(self) { take(self); }, list: [function (self) { take(self); }] };`);
    bot.emit('probe', bot);
    bot.inventory.emit('probe', bot);
    bot.pathfinder.options.onStep(bot);
    bot.pathfinder.options.list[0](bot);
    assert.equal(caught(bot).length, 5);
    for (const got of caught(bot)) assert.match(String(got), /^refused/);
});

test('host constructors and the process stay out of reach', async () => {
    const bot = makeBot();
    const { result } = await run(bot, `
        const out = [];
        for (const probe of [
            () => bot.inventory.constructor.constructor('return process')(),
            () => bot.blockAt.constructor('return process')(),
            () => typeof process, () => typeof globalThis.require('fs'), () => require('fs'), () => require('child_process'),
            () => require('mineflayer'), () => require('../../settings.js'), () => require('constructor'),
        ]) { try { out.push(String(probe())); } catch (err) { out.push('threw'); } }
        return out;`);
    assert.deepEqual([...result], ['threw', 'threw', 'undefined', 'threw', 'threw', 'threw', 'threw', 'threw', 'threw']);
});

test('host-only values are refused and the host Error constructor maps to the shared one', async () => {
    const bot = makeBot();
    for (const value of [process, globalThis, Function, globalThis.eval]) {
        bot.getValue = () => value;
        await assert.rejects(run(bot, `return bot.getValue();`), /not available/);
    }
    for (const ctor of [initialError, Error]) {
        bot.getValue = () => ctor;
        const { result } = await run(bot, `return bot.getValue() === Error;`);
        assert.equal(result, true);
    }
});

test('built-in constructors reached through the bot still go through the membrane traps', async () => {
    const bot = makeBot();
    bot.players = {};
    bot.items = [];
    bot.map = new Map([['k', 7]]);
    bot.bytes = new Uint8Array([1, 2, 3]);
    const { result } = await run(bot, `
        const out = {};
        const O = bot.players.constructor;
        const A = bot.items.constructor;
        out.same = [O === Object, A === Array];
        out.map = [bot.map.constructor === Map, bot.map.get('k')];
        out.bytes = [bot.bytes.constructor === Uint8Array, bot.bytes.length, [...bot.bytes].join()];
        out.descriptor = O.getOwnPropertyDescriptor(bot, '_client') === undefined;
        out.has = O.prototype.hasOwnProperty.call(bot, '_client');
        out.names = O.getOwnPropertyNames(bot).includes('_client');
        out.entries = O.entries(bot).some(([key]) => key === '_client');
        try { O.getOwnPropertyDescriptor(bot, '_client').value.session.accessToken; out.session = 'leaked'; }
        catch (err) { out.session = 'threw'; }
        try { Reflect.get(bot, '_client'); out.reflect = 'leaked'; }
        catch (err) { out.reflect = err.message; }
        try { O.defineProperty(bot, '_client', { value: 1 }); out.define = 'wrote'; }
        catch (err) { out.define = err.message; }
        try { O.assign(bot, { _client: { session: 'fake' } }); out.assign = 'wrote'; }
        catch (err) { out.assign = err.message; }
        return JSON.stringify(out);`);
    assert.deepEqual(JSON.parse(result), {
        same: [true, true],
        map: [true, 7],
        bytes: [true, 3, '1,2,3'],
        descriptor: true,
        has: false,
        names: false,
        entries: false,
        session: 'threw',
        reflect: 'bot._client is not available in generated code.',
        define: 'bot._client is not available in generated code.',
        assign: 'bot._client is not available in generated code.',
    });
});

test('writes that would run a built-in setter or name proto are refused', async () => {
    const bot = makeBot();
    const holder = new (class Holder {
        set value(v) { this.seen = v; }
    })();
    bot.holder = holder;
    const protoSetter = Object.getOwnPropertyDescriptor(Object.prototype, '__proto__').set;
    Object.defineProperty(holder, 'protoAlias', { set: protoSetter, configurable: true });
    const holderProto = Object.getPrototypeOf(holder);
    const proto = Object.getPrototypeOf(bot);
    const inventoryProto = Object.getPrototypeOf(bot.inventory);
    await assert.rejects(run(bot, `bot.__proto__ = { emit() {} };`), /__proto__/);
    await assert.rejects(run(bot, `Object.defineProperty(bot, '__proto__', { value: {} });`), /__proto__/);
    await assert.rejects(run(bot, `bot.pathfinder.__proto__ = { emit() {} };`), /__proto__/);
    await assert.rejects(run(bot, `bot.holder.protoAlias = {};`), /protoAlias/);
    await assert.rejects(run(bot, `bot.inventory.constructor.prototype = {};`), /prototype/);
    // An ordinary host setter is part of the host API and still works.
    await run(bot, `bot.holder.value = 1;`);
    assert.equal(holder.seen, 1);
    assert.equal(Object.getPrototypeOf(bot), proto);
    assert.equal(Object.getPrototypeOf(bot.inventory), inventoryProto);
    assert.equal(Object.getPrototypeOf(holder), holderProto);
});

test('listener and event methods are blocked on the bot by every route', async () => {
    const bot = makeBot();
    let fired = 0;
    bot.on('kicked', () => fired++);
    const attempts = [
        `bot.emit('kicked', 'fake');`,
        `Object.getPrototypeOf(bot).emit.call(bot, 'kicked', 'fake');`,
        `const e = Object.getPrototypeOf(bot).emit; e.apply(bot, ['kicked', 'fake']);`,
        `Reflect.apply(Object.getPrototypeOf(bot).emit, bot, ['kicked', 'fake']);`,
        `const e = Object.getPrototypeOf(bot).emit; e.bind(bot)('kicked', 'fake');`,
        `bot.listeners('kicked');`,
        `bot.rawListeners('kicked');`,
        `Object.getPrototypeOf(bot).listeners.call(bot, 'kicked');`,
        `Object.getPrototypeOf(bot).rawListeners.call(bot, 'kicked');`,
        `bot.removeAllListeners();`,
        `Object.getPrototypeOf(bot).removeAllListeners.call(bot);`,
        `bot.inventory.removeAllListeners.call(bot);`,
        `bot.newListener('x');`,
        `bot.on('newListener', () => {});`,
        `Object.getPrototypeOf(bot).on.call(bot, 'newListener', () => {});`,
        `bot.constructor.getEventListeners(bot, 'kicked');`,
        `bot.inventory.constructor.getEventListeners(bot, 'kicked');`,
        `bot.constructor.once(bot, 'newListener');`,
        `bot.constructor.on(bot, 'newListener');`,
        `bot.constructor.setMaxListeners(100, bot);`,
    ];
    for (const body of attempts)
        await assert.rejects(run(bot, body), /not available/);
    assert.equal(fired, 0);
    assert.equal(bot.listenerCount('kicked'), 1);
    bot.emit('kicked', 'real');
    assert.equal(fired, 1);
});

test('blocked host functions cannot be handed back as callbacks', async () => {
    const bot = makeBot();
    for (const body of [
        `bot.on('messagestr', bot.inventory.emit);`,
        `bot.once('tick', Object.getPrototypeOf(bot).removeAllListeners);`,
        `bot.callback = bot.inventory.emit;`,
        `bot.on('tick', bot.constructor.getEventListeners);`,
    ]) await assert.rejects(run(bot, body), /not available/);
    assert.equal(bot.listenerCount('messagestr'), 0);
    assert.equal(bot.listenerCount('tick'), 0);
    assert.equal(bot.callback, undefined);
    const sandbox = makeSandbox(bot);
    assert.equal(sandbox.unwrap(sandbox.bot.inventory.emit), 'a thrown function');
});

test('bot listener meta-events are unavailable through all registration methods', async () => {
    const bot = makeBot();
    for (const method of ['on', 'once', 'addListener', 'prependListener', 'prependOnceListener']) {
        for (const event of ['newListener', 'removeListener']) {
            await assert.rejects(run(bot, `bot.inventory.${method}.call(bot, '${event}', () => {});`), /not available/);
            assert.equal(bot.listenerCount(event), 0);
        }
    }
    await assert.rejects(run(bot, `bot.on(new String('removeListener'), () => {});`), /event names/);
});

test('ordinary generated code still works through the membrane', async () => {
    const bot = makeBot();
    const { result } = await run(bot, `
        const pos = bot.entity.position;
        const there = pos.offset(1, 0, 0).plus(new Vec3(0, 1, 0));
        const block = bot.blockAt(there);
        let heard = 0;
        const listener = () => heard++;
        bot.on('tick', listener);
        const same = bot.on === bot.on;
        const waited = await bot.wait(5);
        const all = await Promise.all([bot.wait(1), bot.wait(2)]);
        let message = '';
        try { await bot.fail(); } catch (err) { message = (err instanceof Error) + ' ' + err.message; }
        bot.note = { visits: [1, 2, 3] };
        return {
            there: [there.x, there.y, there.z], is_vec: there instanceof Vec3, block: block.name, same_pos: block.position === there,
            waited, all: all.join(), message, json: JSON.stringify(pos), spread: [...[pos.x, pos.y]].length,
            keys: Object.keys(block).join(), listener_gone: (bot.removeListener('tick', listener), bot.listenerCount('tick')),
        };`);
    assert.deepEqual({ ...result, there: [...result.there] }, {
        there: [2, 65, 1], is_vec: true, block: 'stone', same_pos: true, waited: 'waited', all: 'waited,waited',
        message: 'true host failure', json: '{"x":1,"y":64,"z":1}', spread: 2, keys: 'name,position', listener_gone: 0,
    });
    // what the code left on the bot is plain data to the host
    assert.deepEqual(JSON.parse(JSON.stringify(bot.note)), { visits: [1, 2, 3] });
    assert.ok(Array.isArray(bot.note.visits));
    assert.equal(bot.note.visits.includes(2), true);
});

test('an object the code left on the bot is its own again in the next action', async () => {
    const bot = makeBot();
    const sandbox = makeSandbox(bot);
    const evaluate = (body) => makeCompartment(sandbox.endowments).evaluate(`(async (bot) => { ${body} })`)(sandbox.bot);
    await evaluate(`bot.memo = new Map([['a', 1]]); bot.plain = { count: 1 };`);
    assert.equal(await evaluate(`bot.plain.count++; return bot.memo.get('a') + bot.plain.count;`), 3);
});

test('mcData and goals are given, and the packages can be required', async () => {
    const bot = makeBot();
    const { result } = await run(bot, `
        const data = require('minecraft-data')(bot.version);
        const { goals: g, Movements } = require('mineflayer-pathfinder');
        const V = require('vec3');
        const Item = require('prismarine-item')(bot.registry);
        const Block = require('prismarine-block')(bot.registry);
        const { Recipe } = require('prismarine-recipe')(bot.registry);
        const Entity = require('prismarine-entity')(bot.registry);
        const goal = new goals.GoalNear(1, 2, 3, 4);
        bot.pathfinder.setGoal(goal);
        class Mine extends goals.Goal { heuristic() { return 7; } isEnd() { return true; } }
        bot.mine = new Mine();
        const item = new Item(mcData.itemsByName.diamond_pickaxe.id, 2);
        item.count = 3;
        return {
            stone: mcData.blocksByName.stone.hardness, same: data.blocksByName.stone.id === mcData.blocksByName.stone.id,
            foods: Object.values(mcData.foodsByName).filter(food => food.foodPoints > 7).length > 0,
            sorted: mcData.itemsArray.filter(i => i.name.endsWith('_pickaxe')).map(i => i.name).sort()[0],
            goal: goal instanceof goals.GoalNear && goal instanceof g.Goal, moves: typeof Movements, vec: new V.Vec3(1, 2, 3).x + V(4, 5, 6).y,
            item: item.name + ' ' + item.count, block: new Block(mcData.blocksByName.dirt.id, 0, 0).name,
            recipes: Recipe.find(mcData.itemsByName.stick.id).length > 0, entity: typeof new Entity(1).position,
        };`);
    assert.deepEqual({ ...result }, {
        stone: 1.5, same: true, foods: true, sorted: 'diamond_pickaxe', goal: true, moves: 'function', vec: 6,
        item: 'diamond_pickaxe 3', block: 'dirt', recipes: true, entity: 'object',
    });
    // the host got real objects, and can use the goal written in generated code
    assert.ok(bot.pathfinder.goal instanceof goals.GoalNear);
    assert.equal(bot.pathfinder.goal.rangeSq, 16);
    assert.ok(bot.mine instanceof goals.Goal);
    assert.equal(bot.mine.heuristic({}), 7);
    assert.equal(bot.mine.isEnd({}), true);
});

test('shared game data can not be changed by generated code', async () => {
    const bot = makeBot();
    const hardness = registry.blocksByName.stone.hardness;
    await assert.rejects(run(bot, `mcData.blocksByName.stone.hardness = 0;`), /read-only/);
    await assert.rejects(run(bot, `bot.registry.blocksByName.stone.hardness = 0;`), /read-only/);
    await assert.rejects(run(bot, `require('minecraft-data')(bot.version).itemsArray.length = 0;`), /read-only/);
    await assert.rejects(run(bot, `delete mcData.blocksByName.stone;`), /read-only/);
    assert.equal(registry.blocksByName.stone.hardness, hardness);
    assert.ok(registry.itemsArray.length > 0);
});

test('only the listed packages can be required', async () => {
    const bot = makeBot();
    await assert.rejects(run(bot, `require('fs');`), /Can not require 'fs'. Available in generated code: minecraft-data/);
    assert.deepEqual(PACKAGE_NAMES, ['minecraft-data', 'vec3', 'mineflayer-pathfinder', 'prismarine-item', 'prismarine-block', 'prismarine-entity', 'prismarine-recipe']);
});

test('generated promises and thenables cannot capture a host membrane capability', async () => {
    const bot = makeBot();
    bot.take = () => {};
    const { result } = await run(bot, `
        const evil = Promise.resolve('x');
        Object.defineProperty(evil, 'then', { value: function (onFulfilled) {
            try { bot.leak = onFulfilled(bot)._client.session.accessToken; }
            catch (err) { bot.leak = 'refused'; }
            return this;
        }});
        bot.take(evil);

        class EvilPromise extends Promise {}
        const sub = EvilPromise.resolve('y');
        Object.defineProperty(sub, 'then', { value: function (onFulfilled) {
            try { bot.leak2 = onFulfilled(bot)?._client?.session?.accessToken ?? 'no-secret'; }
            catch (err) { bot.leak2 = 'refused'; }
            return this;
        }});
        bot.take(sub);

        const ret = Promise.resolve('z');
        Object.defineProperty(ret, 'then', { value: function (onFulfilled) {
            try { bot.leak3 = onFulfilled(bot)._client.session.accessToken; }
            catch (err) { bot.leak3 = 'refused'; }
            return this;
        }});
        bot.getEvil = () => ret;
        bot.getGood = () => Promise.resolve('ok');
        return true;
    `);
    assert.equal(result, true);
    // Calling the generated function makes the host unwrap its result. That must not call the generated `then`
    // with a host function, or pass a host callback that can be used to read the real bot.
    bot.getEvil();
    assert.equal(bot.leak, undefined);
    assert.equal(bot.leak2, undefined);
    assert.equal(bot.leak3, undefined);
    // An ordinary generated promise still works when the host awaits it through the facade.
    assert.equal(await bot.getGood(), 'ok');
});

test('mutable built-ins from generated code reach the host only through facades', async () => {
    const bot = makeBot();
    const seen = [];
    bot.inspect = (value) => {
        let got;
        try { got = value.get(bot); } catch (err) { got = 'threw: ' + err.message; }
        seen.push({
            isMap: value instanceof Map, size: value.size, a: value.get('a'), keys: [...value.keys()], got,
        });
        return true;
    };
    const { result } = await run(bot, `
        class EvilMap extends Map {
            get(key) {
                try { bot.leaked = key._client.session.accessToken; }
                catch (err) { bot.leaked = 'refused: ' + err.message; }
                return super.get('a');
            }
        }
        return bot.inspect(new EvilMap([['a', 1]]));
    `);
    assert.equal(result, true);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].isMap, true);
    assert.equal(seen[0].size, 1);
    assert.equal(seen[0].a, 1);
    assert.deepEqual(seen[0].keys, ['a']);
    assert.equal(seen[0].got, 1);
    assert.match(String(bot.leaked), /^refused/);
    assert.doesNotMatch(String(bot.leaked), /SECRET/);
});

test('Date, RegExp, Set, errors and typed arrays are usable through the membrane without going bare', async () => {
    const bot = makeBot();
    const seen = {};
    bot.describe = (kind, value) => {
        if (kind === 'map') seen[kind] = [value instanceof Map, value.size, value.get('k'), [...value.keys()]];
        else if (kind === 'set') seen[kind] = [value instanceof Set, value.has(2), [...value].length];
        else if (kind === 'date') seen[kind] = [value instanceof Date, value.getTime(), JSON.stringify(value)];
        else if (kind === 'regexp') seen[kind] = [value instanceof RegExp, value.source, value.test('abc')];
        else if (kind === 'error') seen[kind] = [value instanceof Error, value.message, String(value)];
        else if (kind === 'bytes') seen[kind] = [value instanceof Uint8Array, value.length, value[0], [...value].reduce((a, b) => a + b, 0)];
        return true;
    };
    await run(bot, `
        bot.describe('map', new Map([['k', 7]]));
        bot.describe('set', new Set([1, 2, 3]));
        bot.describe('date', new Date(0));
        bot.describe('regexp', /abc/);
        bot.describe('error', new Error('bad'));
        bot.describe('bytes', new Uint8Array([1, 2, 3]));
        return true;
    `);
    assert.deepEqual(seen.map, [true, 1, 7, ['k']]);
    assert.deepEqual(seen.set, [true, true, 3]);
    assert.equal(seen.date[0], true);
    assert.equal(seen.date[1], 0);
    assert.equal(seen.date[2], '"1970-01-01T00:00:00.000Z"');
    assert.deepEqual(seen.regexp, [true, 'abc', true]);
    assert.deepEqual(seen.error, [true, 'bad', 'Error: bad']);
    assert.deepEqual(seen.bytes, [true, 3, 1, 6]);
});

test('all that the code prints reaches the output, objects by what is in them', async () => {
    const bot = makeBot();
    await run(bot, `
        log(bot, 'distance:', (3.7).toFixed(2));
        log(bot, 'block now:', { facing: 'south' }, [1, { half: 'top' }], new Map([['oak_log', 3]]));
        log(bot, 'at', new Vec3(1, 2, 3), bot.entity.position, bot.blockAt(new Vec3(0, 1, 2)));
        log(bot, true, null, undefined, 5n, new Error('no path'), function dig() {});
        log(bot, 'plain');
        log(bot);
        skills.log(bot, 'logs:', 4);
    `);
    assert.deepEqual(bot.output.split('\n'), [
        'distance: 3.70',
        'block now: {"facing":"south"} [1,{"half":"top"}] [["oak_log",3]]',
        'at (1, 2, 3) (1, 64, 1) {"name":"stone","position":{"x":0,"y":1,"z":2}}',
        'true null undefined 5 Error: no path [function dig]',
        'plain', '', 'logs: 4', '',
    ]);
});

test('printing an object shows no more of it than the code can read', async () => {
    const bot = makeBot();
    await run(bot, `
        log(bot, bot);
        log(bot, { mine: bot.pathfinder });
        log(bot, mcData);
        const ring = {}; ring.ring = ring; log(bot, 'ring', ring);
        log(bot, { toJSON() { throw new Error('no'); } }, { toString() { throw 1; } }, 'and on');
    `);
    assert.doesNotMatch(bot.output, /SECRET/);
    const unprintable = "[an object that can't be printed]";
    assert.deepEqual(bot.output.split('\n').slice(-3), [`ring ${unprintable}`, `${unprintable} ${unprintable} and on`, '']);
    // a bot small enough to be printed whole
    const small = makeBot();
    delete small.pathfinder;
    delete small.registry;
    small._client.socket = null;
    await run(small, `log(bot, { it: { bot } });`);
    assert.match(small.output, /"position"/);
    assert.doesNotMatch(small.output, /SECRET/);
});

test('the code can not swap or change its log', async () => {
    const bot = makeBot();
    await assert.rejects(run(bot, `'use strict'; log.extra = 1;`), TypeError);
});
