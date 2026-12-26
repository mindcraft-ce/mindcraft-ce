// PAGE_REQUESTS (src/agent/page/points.js): what the MindServer page may ask of a bot is what its modules answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAGE_REQUESTS, answerPage, pageStateOf } from '../../src/agent/page/points.js';
import { attach } from '../helpers/attach.js';
import { pageServer } from '../helpers/page_server.js';

test('a module answers a request, and one that throws says why', async () => {
    const agent = { bot: {}, name: 'Andy' };
    assert.deepEqual(await answerPage(agent, 'add', {}), { error: 'This bot has no answer to that.' });
    attach(agent, ctx => {
        ctx.register(PAGE_REQUESTS, { name: 'add', answer: async (who, { a, b }) => { if (b === undefined) throw new Error('Two numbers.'); return `${who.name}: ${a + b}`; } });
        assert.throws(() => ctx.register(PAGE_REQUESTS, { name: 'add', answer() {} }), /already/);
    });
    attach(agent, ctx => ctx.register(PAGE_REQUESTS, { name: 'mood', answer() {}, state: who => `${who.name} is well` }));
    assert.deepEqual(pageStateOf(agent), { add: null, mood: 'Andy is well' });
    assert.deepEqual(await answerPage(agent, 'add', { a: 1, b: 2 }), { result: 'Andy: 3' });
    assert.deepEqual(await answerPage(agent, 'add'), { error: 'Two numbers.' });
    assert.deepEqual(await answerPage(null, 'add'), { error: 'This bot has no answer to that.' });
});

test('the page asks through the MindServer, and a bot can\'t ask for it', async t => {
    const server = await pageServer(t);
    const page = await server.page(), bot = await server.bot('Andy');
    bot.on('ask-bot', (name, args, callback) => callback({ result: [name, args] }));
    assert.deepEqual(await page.ask('ask-bot', 'Andy', 'add', { a: 1 }), { result: ['add', { a: 1 }] });
    assert.match((await page.ask('ask-bot', 'Nobody', 'add', {})).error, /not in game/);
    assert.match((await bot.ask('ask-bot', 'Andy', 'add', {})).error, /Unauthorized/);
});
