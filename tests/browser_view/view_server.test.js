// The server a page draws the bot's view from: what it sends a page that opens, and as the bot goes on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Server } from 'node:net';
import path from 'node:path';
import { io } from 'socket.io-client';
import { Vec3 } from 'vec3';
import registryFactory from 'prismarine-registry';
import chunkFactory from 'prismarine-chunk';
import { GAME_VERSION } from '../helpers/game_version.js';
import { needsViewerPackages } from '../helpers/viewer_packages.js';
import { tempDir } from '../helpers/temp_dir.js';
import { asInBrowser } from '../helpers/view_page.js';
import { World } from '../../src/agent/browser_view/page/world.js';

const options = { skip: needsViewerPackages };
const { startViewServer } = needsViewerPackages ? {} : await import('../../src/agent/browser_view/view_server.js');
const CODE = { page: 'the page', worker: 'the worker' };

/** A bot on one column of stone, and one pig. */
function fakeBot() {
    const registry = registryFactory(GAME_VERSION);
    const column = new (chunkFactory(registry))({ minY: -64, worldHeight: 384 });
    column.setBlockStateId(new Vec3(1, 60, 1), registry.blocksByName.stone.defaultState);
    return Object.assign(new EventEmitter(), {
        registry, username: 'Andy',
        world: { getColumnAt: pos => Promise.resolve(pos.x === 0 && pos.z === 0 ? column : null), getBiome: () => 0 },
        entity: { id: 1, position: new Vec3(1.5, 61, 1.5), yaw: 1, pitch: 0.5 },
        entities: { 7: { id: 7, name: 'pig', position: new Vec3(3, 61, 3), width: 0.9, height: 0.9 } },
    });
}

function assetsFolder() {
    const root = tempDir('view-');
    mkdirSync(path.join(root, 'blocksStates'));
    writeFileSync(path.join(root, 'blocksStates', 'x.json'), '{"stone":{}}');
    return { root, name: 'x' };
}

/** A server for the bot and a page's connection to it, both closed when the test ends. `heard(name)` waits for a message. */
async function open(t, bot) {
    const server = await startViewServer(bot, { port: 0, code: CODE, assets: assetsFolder() });
    const socket = io(`http://127.0.0.1:${server.port}`, { transports: ['websocket'], reconnection: false });
    const kept = {}, waiting = {};
    socket.onAny((name, data) => { const next = waiting[name]?.shift(); if (next) next(data); else (kept[name] ??= []).push(data); });
    const heard = name => (kept[name]?.length ? Promise.resolve(kept[name].shift()) : new Promise(resolve => (waiting[name] ??= []).push(resolve)));
    t.after(async () => { socket.close(); await server.close(); });
    return { server, socket, heard };
}

test('a page is served with its code, its assets, and the library\'s textures of mobs', options, async t => {
    const { server } = await open(t, fakeBot());
    const get = async file => { const response = await fetch(`http://127.0.0.1:${server.port}/${file}`); return { status: response.status, packed: response.headers.get('content-encoding'), text: await response.text() }; };
    assert.match((await get('')).text, /<script src="page\.js">/);
    assert.equal((await get('page.js')).text, 'the page');
    assert.equal((await get('worker.js')).text, 'the worker');
    // 19 MB of models for a real version, and under half of one packed.
    assert.deepEqual(await get('blocksStates/x.json'), { status: 200, packed: 'gzip', text: '{"stone":{}}' });
    assert.equal((await get('textures/1.16.4/entity/pig/pig.png')).status, 200);
    assert.equal((await get('../package.json')).status, 404);
});

test('a page that opens is told at once what to draw with, where the bot looks from, and what is round it', options, async t => {
    const { heard } = await open(t, fakeBot());
    assert.deepEqual(await heard('view'), { assets: 'x' });
    assert.deepEqual(await heard('position'), { pos: { x: 1.5, y: 61, z: 1.5 }, yaw: 1, pitch: 0.5 }, 'also for a bot that stands still');
    const { x, z, chunk } = await heard('loadChunk');
    assert.deepEqual([x, z, chunk.palette[1].name], [0, 0, 'stone']);
    assert.equal((await heard('entity')).name, 'pig');
});

test('the page follows the bot: its moves, blocks that change, land that is unloaded', options, async t => {
    const bot = fakeBot();
    const { heard } = await open(t, bot);
    await heard('position');
    await heard('loadChunk');
    bot.entity.yaw = 2;
    bot.emit('move');
    assert.equal((await heard('position')).yaw, 2);
    bot.emit('blockUpdate', { position: new Vec3(1, 60, 1) }, { stateId: bot.registry.blocksByName.glass.defaultState });
    const update = await heard('blockUpdate');
    assert.deepEqual([update.pos, update.stateId.name], [{ x: 1, y: 60, z: 1 }, 'glass']);
    bot.emit('chunkColumnUnload', new Vec3(0, 0, 0));
    assert.deepEqual(await heard('unloadChunk'), { x: 0, z: 0 });
});

test('a mob with no model of its own is drawn as the one it looks like', options, async t => {
    const bot = fakeBot();
    const { heard } = await open(t, bot);
    await heard('entity');
    for (const [name, drawn] of [['trader_llama', 'llama'], ['bogged', 'skeleton'], ['spruce_chest_boat', 'boat'], ['cow', 'cow'], ['item', 'item']]) {
        bot.emit('entitySpawn', { id: 9, name, position: new Vec3(0, 0, 0) });
        assert.equal((await heard('entity')).name, drawn);
    }
    bot.emit('entityMoved', { id: 9, position: new Vec3(1, 0, 0), yaw: 0, pitch: 0 });
    assert.equal((await heard('entity')).name, undefined, 'a move names no mob');
});

test('a column with blocks from the bottom of the world to the top arrives whole', options, async t => {
    const bot = fakeBot();
    const column = await bot.world.getColumnAt(new Vec3(0, 0, 0));
    for (let y = -64; y < 320; y += 16) column.setBlockStateId(new Vec3(2, y, 3), bot.registry.blocksByName.stone.defaultState);
    const server = await startViewServer(bot, { port: 0, code: CODE, assets: assetsFolder() });
    const world = new World();
    const socket = io(`http://127.0.0.1:${server.port}`, { transports: ['websocket'], reconnection: false });
    t.after(async () => { socket.close(); await server.close(); });
    await new Promise((resolve, reject) => {
        socket.on('disconnect', reason => reject(new Error(reason)));
        socket.on('loadChunk', ({ x, z, chunk }) => { world.addColumn(x, z, asInBrowser(chunk)); resolve(); });
    });
    for (let y = -64; y < 320; y += 16) assert.equal(world.getBlock(new Vec3(2, y, 3)).name, 'stone', `at ${y}`);
});

test('a page closed, or the server, leaves nothing listening to the bot', options, async t => {
    const bot = fakeBot();
    const { server, socket, heard } = await open(t, bot);
    await heard('entity');
    assert.ok(bot.eventNames().length > 0);
    const gone = once(server, 'left');
    socket.close();
    await gone;
    assert.deepEqual(bot.eventNames(), []);
    await server.close();
    await assert.rejects(fetch(`http://127.0.0.1:${server.port}/`));
});

test('nothing a page sends reaches the bot\'s side', options, async t => {
    const { socket, heard } = await open(t, fakeBot());
    await heard('view');
    socket.emit('mouseClick', { origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: -1, z: 0 }, button: 0 });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(socket.connected, true); // an error there would end the test's process
});

test('it listens where the MindServer does: on this computer alone, unless another address is named', options, async t => {
    const saved = process.env.MINDCRAFT_BIND_HOST;
    t.after(() => { if (saved === undefined) delete process.env.MINDCRAFT_BIND_HOST; else process.env.MINDCRAFT_BIND_HOST = saved; });
    const listen = t.mock.method(Server.prototype, 'listen');
    for (const [named, host] of [[undefined, '127.0.0.1'], ['0.0.0.0', '0.0.0.0']]) {
        if (named) process.env.MINDCRAFT_BIND_HOST = named; else delete process.env.MINDCRAFT_BIND_HOST;
        await open(t, fakeBot());
        assert.equal(listen.mock.calls.at(-1).arguments[1], host);
    }
});

test('the page of another website sees nothing of the bot', options, async t => {
    const { server } = await open(t, fakeBot());
    const connects = async extraHeaders => {
        const socket = io(`http://127.0.0.1:${server.port}`, { transports: ['websocket'], reconnection: false, extraHeaders });
        t.after(() => socket.close());
        return await Promise.race([once(socket, 'connect').then(() => true), once(socket, 'connect_error').then(() => false)]);
    };
    assert.equal(await connects({ Origin: `http://127.0.0.1:${server.port}` }), true, 'its own page');
    assert.equal(await connects({ Origin: 'https://example.com' }), false);
    assert.equal(await connects({ Origin: `http://example.com:${server.port}`, Host: `example.com:${server.port}` }), false, 'nor by a name made to lead here');
});

test('a port that is taken is an error, not the end of the agent', options, async t => {
    const { server } = await open(t, fakeBot());
    await assert.rejects(startViewServer(fakeBot(), { port: server.port, code: CODE, assets: assetsFolder() }), { code: 'EADDRINUSE' });
});

test('land that cannot be read is left out, and the bot goes on', options, async t => {
    const warned = t.mock.method(console, 'warn', () => {});
    const bot = fakeBot();
    bot.world.getBiome = () => { throw new Error('no biome here'); };
    const { heard } = await open(t, bot);
    assert.equal((await heard('entity')).name, 'pig');
    await new Promise(resolve => setTimeout(resolve, 200)); // a promise nobody caught would end the test's process
    assert.match(warned.mock.calls[0].arguments.join(' '), /no biome here/);
    assert.equal(warned.mock.callCount(), 1);
});
