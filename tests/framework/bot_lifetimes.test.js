// A bot's events become the kernel's lifetimes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createKernel, followBot } from '../../src/agent/framework/index.js';

/** A kernel with one module that writes each lifetime it is told of into `seen`. */
function watching() {
    const seen = [];
    const kernel = createKernel();
    kernel.add({ name: 'watch', setup: ctx => {
        for (const lifetime of ['plugins', 'firstSpawn', 'spawn']) ctx.at(lifetime, () => seen.push(lifetime));
        ctx.at('scope', (life, scope) => seen.push(`scope ${scope}`));
    } });
    return { kernel, seen };
}
const scope = bot => bot.game.dimension;

test('a new bot: plugins, then at its first spawn the first spawn, the scope and the spawn', () => {
    const { kernel, seen } = watching();
    const bot = Object.assign(new EventEmitter(), { game: { dimension: 'overworld' } });
    followBot(kernel, bot, { scope });
    assert.deepEqual(seen, []);
    bot.emit('inject_allowed');
    assert.deepEqual(seen, ['plugins']);
    bot.emit('spawn');
    assert.deepEqual(seen, ['plugins', 'firstSpawn', 'scope overworld', 'spawn']);
});

test('a respawn where it was is a spawn only; in another dimension it is a scope too', () => {
    const { kernel, seen } = watching();
    const bot = Object.assign(new EventEmitter(), { game: { dimension: 'overworld' } });
    followBot(kernel, bot, { scope });
    bot.emit('inject_allowed');
    bot.emit('spawn');
    seen.length = 0;
    bot.emit('spawn');
    assert.deepEqual(seen, ['spawn']);
    bot.game.dimension = 'the_nether';
    bot.emit('spawn');
    assert.deepEqual(seen, ['spawn', 'scope the_nether', 'spawn']);
});

test('a bot handed over with its plugins in, or already in the world, is past those lifetimes at once', () => {
    const loaded = watching();
    followBot(loaded.kernel, Object.assign(new EventEmitter(), { chat() {}, game: { dimension: 'overworld' } }), { scope });
    assert.deepEqual(loaded.seen, ['plugins']);

    const spawned = watching();
    const bot = Object.assign(new EventEmitter(), { entity: { position: {} }, game: { dimension: 'the_end' } });
    followBot(spawned.kernel, bot, { scope });
    assert.deepEqual(spawned.seen, ['plugins', 'firstSpawn', 'scope the_end', 'spawn']);
    // The plugins' own announcement, should it still come, changes nothing.
    bot.emit('inject_allowed');
    assert.equal(spawned.seen.length, 4);
});

test('a stand-in with no events to tell of its life by is taken as it stands, in the world', () => {
    const { kernel, seen } = watching();
    const stop = followBot(kernel, { game: { dimension: 'overworld' } }, { scope });
    assert.deepEqual(seen, ['plugins', 'firstSpawn', 'scope overworld', 'spawn']);
    stop();
});

test('a spawn with no word of the plugins before it still brings them first', () => {
    const { kernel, seen } = watching();
    const bot = Object.assign(new EventEmitter(), { game: { dimension: 'overworld' } });
    followBot(kernel, bot, { scope });
    bot.emit('spawn');
    assert.deepEqual(seen, ['plugins', 'firstSpawn', 'scope overworld', 'spawn']);
});

test('following stops when asked', () => {
    const { kernel, seen } = watching();
    const bot = Object.assign(new EventEmitter(), { game: { dimension: 'overworld' } });
    const stop = followBot(kernel, bot, { scope });
    stop();
    bot.emit('inject_allowed');
    bot.emit('spawn');
    assert.deepEqual(seen, []);
    assert.equal(bot.listenerCount('spawn'), 0);
});

test('a kernel that is disposed of is no longer told, and leaves no listener on the bot', () => {
    const bot = Object.assign(new EventEmitter(), { game: { dimension: 'overworld' } });
    for (let round = 0; round < 3; round++) {
        const kernel = createKernel();
        followBot(kernel, bot, { scope });
        kernel.dispose();
    }
    assert.deepEqual([bot.listenerCount('spawn'), bot.listenerCount('inject_allowed')], [0, 0]);
});
