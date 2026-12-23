// Registries: a list the agent keeps that modules add entries to, while they are set up; and the one there is,
// the commands (src/agent/commands/points.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createKernel, defineRegistry } from '../../src/agent/framework/index.js';
import { COMMANDS } from '../../src/agent/commands/points.js';
import { commandExists, getCommand, getCommandDocs, getCommands, isAction, parseCommandMessage } from '../../src/agent/commands/index.js';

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

// ---- The commands ----

const command = (name, answer) => ({ name, description: 'For this test.', perform: () => answer });

test('a module\'s command is its agent\'s while the module is on the agent', () => {
    const agent = { blocked_actions: [] };
    const kernel = createKernel({ agent });
    kernel.add({ name: 'storage', setup: ctx => {
        ctx.register(COMMANDS, command('!testTidy', 'tidied'), { action: true });
        ctx.register(COMMANDS, command('!testShelves', 'three shelves'));
    } });
    assert.equal(getCommand('!testTidy', agent).perform(), 'tidied');
    assert.deepEqual([isAction('!testTidy', agent), isAction('!testShelves', agent)], [true, false]);
    assert.deepEqual([isAction('!collectBlocks', agent), isAction('!stats', agent)], [true, false], 'Mindcraft-CE\'s are as they were');
    assert.equal(commandExists('testTidy', agent), true);
    assert.deepEqual(parseCommandMessage('!testTidy', agent), { commandName: '!testTidy', args: [] });
    assert.deepEqual(getCommands(agent).slice(-2).map(each => each.name), ['!testTidy', '!testShelves'], 'after Mindcraft-CE\'s, in the order added');
    assert.match(getCommandDocs(agent), /!testTidy: For this test\./);

    assert.equal(getCommand('!testTidy'), undefined, 'not another agent\'s');
    assert.equal(parseCommandMessage('!testTidy'), '!testTidy is not a command.');
    assert.doesNotMatch(getCommandDocs({ blocked_actions: [] }), /!testTidy/);
    assert.match(kernel.describe(), /commands {2}storage: !testTidy, !testShelves/);

    kernel.dispose();
    assert.equal(getCommand('!testTidy', agent), undefined);
    assert.equal(getCommand('!testShelves', agent), undefined);
});

test('a command\'s name that is taken is an error, whoever has it', () => {
    const agent = {};
    const kernel = createKernel({ agent });
    kernel.add({ name: 'fair', setup: ctx => ctx.register(COMMANDS, command('!testRecall', 'what was seen')) });
    assert.throws(() => kernel.add({ name: 'careless', setup: ctx => ctx.register(COMMANDS, command('!testRecall', 'mine')) }),
        /Module "careless" failed to set up: the command !testRecall is another's already/);
    assert.throws(() => kernel.add({ name: 'bold', setup: ctx => ctx.register(COMMANDS, command('!stats', 'mine')) }),
        /Module "bold" failed to set up: the command !stats is another's already/);
    assert.throws(() => kernel.add({ name: 'vague', setup: ctx => ctx.register(COMMANDS, { name: 'testNoBang', perform() {} }) }),
        /A command needs a name starting with "!" and a perform function/);
    assert.equal(getCommand('!testRecall', agent).perform(), 'what was seen');
    kernel.dispose();
});

test('a command the agent has blocked is left out wherever its commands are read, a module\'s too', () => {
    const agent = { blocked_actions: ['!testTidy', '!collectBlocks', '!stats'] };
    const kernel = createKernel({ agent });
    // The module comes after the agent's list was made: the list still holds for its command.
    kernel.add({ name: 'storage', setup: ctx => ctx.register(COMMANDS, command('!testTidy', 'tidied'), { action: true }) });
    for (const name of ['!testTidy', '!collectBlocks']) {
        assert.equal(getCommand(name, agent), undefined, name);
        assert.equal(commandExists(name, agent), false, name);
        assert.equal(parseCommandMessage(name === '!testTidy' ? name : '!collectBlocks("oak_log", 1)', agent), `${name} is not a command.`);
        assert.ok(!getCommands(agent).some(each => each.name === name), name);
    }
    assert.ok(getCommand('!stats', agent), 'a command that cannot be blocked stays');
    const docs = getCommandDocs(agent);
    assert.match(docs, /^!stats: /m, 'and the model is told of it');
    assert.doesNotMatch(docs, /^!(testTidy|collectBlocks): /m);
    // Another agent in the same process has its own list.
    assert.ok(getCommand('!collectBlocks', { blocked_actions: [] }));
    assert.ok(getCommand('!collectBlocks'), 'and asked with no agent, the commands are Mindcraft-CE\'s, all of them');
    agent.blocked_actions = [];
    assert.equal(getCommand('!testTidy', agent).perform(), 'tidied', 'the command was left out, not taken away');
    kernel.dispose();
});
