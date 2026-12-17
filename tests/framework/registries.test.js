// Registries: a list the agent keeps that modules add entries to, while they are set up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createKernel, defineRegistry } from '../../src/agent/framework/index.js';

/** A registry over a plain list, which refuses a name twice. */
function shelf() {
    const held = [];
    const registry = defineRegistry({
        name: 'shelf', about: 'Things on a shelf',
        put({ by }, entry, { front = false } = {}) {
            if (held.some(other => other.name === entry.name)) throw new Error(`${entry.name} is on the shelf already`);
            const placed = { ...entry, by };
            if (front) held.unshift(placed); else held.push(placed);
            return () => held.splice(held.indexOf(placed), 1);
        },
    });
    return { registry, names: () => held.map(entry => `${entry.name} (${entry.by})`) };
}

test('a registry is checked when it is defined', () => {
    assert.throws(() => defineRegistry({ name: 'Shelf', about: 'x', put() {} }), /a registry's name is lower case/);
    assert.throws(() => defineRegistry({ name: 'shelf', put() {} }), /registry "shelf" needs a line that says what it holds/);
    assert.throws(() => defineRegistry({ name: 'shelf', about: 'x' }), /registry "shelf" needs put/);
    assert.throws(() => defineRegistry({ name: 'shelf', about: 'x', put() {}, add() {} }), /registry "shelf" has "add", which no registry has/);
    assert.ok(Object.isFrozen(shelf().registry));
});

test('what a module adds in its setup is in the list, with the options it gave, until the module is taken off', () => {
    const { registry, names } = shelf();
    const kernel = createKernel();
    kernel.load([
        { name: 'storage', setup: ctx => { ctx.register(registry, { name: 'jar' }); ctx.register(registry, { name: 'tin' }); } },
        { name: 'farming', setup: ctx => ctx.register(registry, { name: 'seeds' }, { front: true }) },
    ]);
    assert.deepEqual(names(), ['seeds (farming)', 'jar (storage)', 'tin (storage)']);
    assert.match(kernel.describe(), /# Registries, by name: what each module added, in the order added\nshelf {2}storage: jar, tin; farming: seeds\n$/);
    kernel.remove('storage');
    assert.deepEqual(names(), ['seeds (farming)']);
    kernel.dispose();
    assert.deepEqual(names(), []);
    assert.doesNotMatch(kernel.describe(), /# Registries/, 'a list nothing was added to is not listed');
});

test('an entry the list refuses stops the module\'s setup, with its name and the reason, and what it had added is taken out', () => {
    const { registry, names } = shelf();
    const kernel = createKernel();
    kernel.add({ name: 'storage', setup: ctx => ctx.register(registry, { name: 'jar' }) });
    assert.throws(() => kernel.add({ name: 'farming', setup: ctx => { ctx.register(registry, { name: 'seeds' }); ctx.register(registry, { name: 'jar' }); } }),
        /Module "farming" failed to set up: jar is on the shelf already/);
    assert.deepEqual(names(), ['jar (storage)']);
});

test('the lists are settled when setup is over: nothing is added at a lifetime, or later', () => {
    const { registry, names } = shelf();
    const kernel = createKernel();
    let later = null;
    kernel.add({ name: 'storage', setup: ctx => {
        later = () => ctx.register(registry, { name: 'late' });
        ctx.at('spawn', life => life.register(registry, { name: 'jar' }));
    } });
    assert.throws(() => kernel.enter('spawn'), /Module "storage" failed at "spawn": "storage" cannot add to "shelf" now/);
    assert.throws(later, /"storage" cannot add to "shelf" now: a registry takes a module's entries while the module is set up/);
    assert.deepEqual(names(), []);
    // A lifetime that has come already is handled at once, in the middle of setup: no entry is added there either.
    assert.throws(() => kernel.add({ name: 'farming', setup: ctx => ctx.at('spawn', life => life.register(registry, { name: 'seeds' })) }),
        /cannot add to "shelf" now/);
});

test('a host adds an entry from outside any module, at any time, and takes it out again', () => {
    const { registry, names } = shelf();
    const kernel = createKernel();
    const undo = kernel.register(registry, { name: 'jar' }, {}, 'test');
    assert.deepEqual(names(), ['jar (test)']);
    undo();
    assert.deepEqual(names(), []);
});
