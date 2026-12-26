// The MindServer's side of the live log: lines are kept and passed on as they come, a page that opens later gets what
// came before, and the end of what the bot printed comes with it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pageServer } from '../helpers/page_server.js';
import { BotLog, endOf } from '../../src/mindcraft/bot_logs.js';
import { tempDir } from '../helpers/temp_dir.js';

test('a line goes to the open pages at once, and to a page opened later with the others', async t => {
    const server = await pageServer(t);
    const page = await server.page(), bot = await server.bot('Andy');
    const heard = once(page, 'bot-log');
    bot.emit('bot-log', { id: 'a.1', at: 1, type: 'tool', name: 'dig', status: 'running' });
    assert.deepEqual(await heard, ['Andy', { id: 'a.1', at: 1, type: 'tool', name: 'dig', status: 'running' }]);
    bot.emit('bot-log', { id: 'a.2', at: 2, type: 'said', text: 'hi' });
    bot.emit('bot-log', { id: 'a.1', at: 1, type: 'tool', name: 'dig', status: 'ok' });
    bot.emit('bot-log', { no: 'line' });
    await bot.ask('get-settings', 'Andy');
    const later = await (await server.page()).ask('get-bot-log', 'Andy');
    assert.deepEqual(later.lines.map(line => [line.id, line.status]), [['a.1', 'ok'], ['a.2', undefined]]);
    assert.equal(later.on, true);
    assert.match((await page.ask('get-bot-log', 'Nobody')).error, /not found/);
});

test('the end of the bot\'s output comes from the start of a line, with no key in it', async t => {
    const server = await pageServer(t);
    process.env.PAGE_TEST_API_KEY = 'sk-page-0123456789';
    t.after(() => { delete process.env.PAGE_TEST_API_KEY; });
    await server.bot('Andy', { live_log: false });
    mkdirSync(path.join(server.dir, 'Andy'), { recursive: true });
    writeFileSync(path.join(server.dir, 'Andy', 'output.log'), `${'x'.repeat(50)}\n`.repeat(1000) + 'using sk-page-0123456789\nlast\n');
    const { output, on } = await (await server.page()).ask('get-bot-log', 'Andy');
    assert.equal(on, false);
    assert.match(output, /^x{50}\n/);
    assert.match(output, /\nusing \[secret\]\nlast\n$/);
    assert.ok(output.length < 17000);
});

test('a bot\'s process can\'t read the log of a page\'s, and only the newest lines are kept', async t => {
    const server = await pageServer(t);
    const bot = await server.bot('Andy');
    assert.match((await bot.ask('get-bot-log', 'Andy')).error, /Unauthorized/);
    const log = new BotLog(3);
    for (let i = 0; i < 5; i++) log.put({ id: String(i), type: 'said' });
    assert.deepEqual(log.list().map(line => line.id), ['2', '3', '4']);
    assert.equal(log.put({ id: 'big', type: 'said', text: 'x'.repeat(30000) }), false);
    assert.deepEqual(endOf(path.join(tempDir('no-log-'), 'none')), { text: '', size: 0 });
});
