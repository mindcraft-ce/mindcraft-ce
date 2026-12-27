// The browser view as a module (src/agent/browser_view/): when it is up, and what the MindServer's page is told of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { kernelOf, runAlone } from '../../src/agent/framework/index.js';
import { browserView } from '../../src/agent/browser_view/index.js';

const settled = () => new Promise(resolve => setImmediate(resolve));

/** An agent, second of its session, with the view on: `opened` is what the view was opened with, `told` the status. */
function agentWithView({ open = () => Promise.resolve(), config = {} } = {}) {
    const bot = Object.assign(new EventEmitter(), { version: '26.1.2' });
    const agent = { name: 'Andy', bot, count_id: 1, prompter: { profile: {} } };
    const seen = { opened: [], told: [], closed: 0 };
    runAlone(browserView, agent, {
        config: { render_bot_view: true, ...config },
        open: async (...args) => { seen.opened.push(args); await open(); return { close: () => { seen.closed++; } }; },
        report: status => seen.told.push(status),
    });
    return { bot, seen, kernel: kernelOf(agent), spawn: async () => { bot.entity = { position: { x: 0, y: 64, z: 0 } }; bot.emit('spawn'); await settled(); await settled(); } };
}

test('the view is off unless render_bot_view asks for it', () => {
    assert.equal(browserView.enabled({}), false);
    assert.equal(browserView.enabled({ render_bot_view: false }), false);
    assert.equal(browserView.enabled({ render_bot_view: true }), true);
});

test('it opens once the bot is in the world, on the agent\'s own port, and the page is told when it is ready', async () => {
    const { bot, seen, spawn } = agentWithView();
    assert.deepEqual(seen.opened, []);
    await spawn();
    assert.deepEqual(seen.opened, [[bot, { port: 3001, version: '26.1.2' }]]);
    assert.deepEqual(seen.told.map(({ available }) => available), [false, true], 'not there yet, then there');
    assert.match(seen.told[0].error, /getting ready/);
    await spawn();
    assert.equal(seen.opened.length, 1, 'a respawn keeps the view');
});

test('a view that can\'t open says why on the page, and the bot plays on', async t => {
    t.mock.method(console, 'error', () => {});
    const { seen, spawn } = agentWithView({ open: () => Promise.reject(Object.assign(new Error('listen EADDRINUSE: address already in use :::3001'), { code: 'EADDRINUSE' })) });
    await spawn();
    assert.deepEqual(seen.told.at(-1), { available: false, error: 'listen EADDRINUSE: address already in use :::3001' });
});

test('packages left out of the install are named, with how to put them in', async t => {
    t.mock.method(console, 'error', () => {});
    const { seen, spawn } = agentWithView({ open: () => Promise.reject(Object.assign(new Error("Cannot find package 'esbuild' imported from /app/x.js"), { code: 'ERR_MODULE_NOT_FOUND' })) });
    await spawn();
    assert.match(seen.told.at(-1).error, /^render_bot_view needs the optional packages .*esbuild.*without --omit=optional/);
});

test('the view closes with the agent, one that was still opening too', async () => {
    const up = agentWithView();
    await up.spawn();
    up.kernel.dispose();
    assert.equal(up.seen.closed, 1);

    let opened;
    const opening = agentWithView({ open: () => new Promise(resolve => { opened = resolve; }) });
    await opening.spawn();
    opening.kernel.dispose();
    opened();
    await settled();
    assert.equal(opening.seen.closed, 1);
    assert.equal(opening.seen.told.some(({ available }) => available), false);
});
