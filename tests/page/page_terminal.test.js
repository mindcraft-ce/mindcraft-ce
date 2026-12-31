// The bots from a terminal (src/mindcraft/terminal.js): it asks the MindServer that is running, and says what is wrong
// when there is none, or no such bot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { io } from 'socket.io-client';
import { pageServer } from '../helpers/page_server.js';
import { rowOf, runCommand } from '../../src/mindcraft/terminal.js';
import { endOf } from '../../src/mindcraft/bot_logs.js';
import { resolveScanOptions } from '../../src/mindcraft/mcserver.js';
import { until } from '../helpers/brain_at_work.js';
import { tempDir } from '../helpers/temp_dir.js';

/** Runs a command and answers its exit code with what it printed; the errors come first, as `!text`. */
async function run(t, url, command, options = {}) {
    const rows = [];
    t.mock.method(console, 'error', text => rows.push(`!${text}`));
    return { code: await runCommand(command, { url, print: text => rows.push(...text.split('\n')), ...options }), rows };
}

/** Takes the server's only bot out, and waits until the MindServer has seen it go. */
async function leave(server, bot) {
    let connected = true;
    (await server.page()).on('agents-status', ([status]) => { connected = status.socket_connected; });
    bot.disconnect();
    await until(() => !connected);
}

test('status says what each bot is doing', async t => {
    const server = await pageServer(t);
    assert.deepEqual(await run(t, server.url, 'status'), { code: 0, rows: ['No bots.'] });
    const andy = await server.bot('Andy', { port: 1234, minecraft_version: '26.4' });
    andy.on('get-status', callback => callback({ status: 'acting', action: 'collectBlocks' }));
    const bea = await server.bot('Beatrice', { port: 1234, minecraft_version: '26.4' });
    bea.disconnect();
    // its going is seen by the MindServer in its own time
    let code, rows;
    for (let i = 0; i < 40 && !rows?.at(-1).includes('stopped'); i++) ({ code, rows } = await run(t, server.url, 'status'));
    assert.equal(code, 0);
    assert.deepEqual(rows, ['Andy      acting: collectBlocks  (localhost:1234, 26.4)', 'Beatrice  stopped  (localhost:1234, 26.4)']);
});

test('start and stop go to the MindServer, by the bot\'s name in any case, and a refusal is said', async t => {
    const asked = [];
    const server = await pageServer(t, { agent_control: { getAgentProcess() {}, stopAgent: name => asked.push(['stop', name]),
        startAgent: async name => { asked.push(['start', name]); return asked.length > 2 ? { success: false, error: 'No such version.' } : { success: true }; } } });
    const andy = await server.bot('Andy');
    assert.deepEqual(await run(t, server.url, 'start', { bot: 'Andy' }), { code: 0, rows: ['Andy is running already.'] });
    assert.deepEqual(await run(t, server.url, 'stop', { bot: 'andy' }), { code: 0, rows: ['Andy is stopping.'] });
    await leave(server, andy);
    assert.deepEqual(await run(t, server.url, 'start', { bot: 'Andy' }), { code: 0, rows: ['Andy is starting.'] });
    assert.deepEqual(await run(t, server.url, 'start', { bot: 'Andy' }), { code: 1, rows: ['!No such version.'] });
    assert.deepEqual(await run(t, server.url, 'stop', { bot: 'Bo' }), { code: 1, rows: ['!There is no bot named Bo. There is Andy.'] });
    assert.deepEqual(asked, [['stop', 'Andy'], ['start', 'Andy'], ['start', 'Andy']]);
});

test('a start is waited for as long as a search of the LAN for its server takes', async t => {
    const server = await pageServer(t), waits = [];
    await leave(server, await server.bot('Andy'));
    const open = (...args) => {
        const socket = io(...args), timeout = socket.timeout.bind(socket);
        socket.timeout = ms => { waits.push(ms); return timeout(ms); };
        return socket;
    };
    assert.equal((await run(t, server.url, 'start', { bot: 'Andy', open })).rows[0], 'Andy is starting.');
    const { startPort, endPort, concurrency } = resolveScanOptions();
    assert.ok(waits.at(-1) > (endPort - startPort + 1) / concurrency * 100 * 1.5, `${waits.at(-1)} ms`);
});

test('logs shows the end of the output and what the bot did, and follows it, each call once it has its result', async t => {
    const server = await pageServer(t);
    const bot = await server.bot('Andy');
    mkdirSync(path.join(server.dir, 'Andy'), { recursive: true });
    const file = path.join(server.dir, 'Andy', 'output.log');
    writeFileSync(file, Array.from({ length: 50 }, (_, i) => `row ${i}\n`).join(''));
    bot.emit('bot-log', { id: 'a.1', at: 0, type: 'said', text: 'hi' });
    bot.emit('bot-log', { id: 'a.2', at: 0, type: 'tool', name: 'dig', args: { n: 3 }, status: 'running' });
    await bot.ask('get-settings', 'Andy');
    const { rows } = await run(t, server.url, 'logs', { bot: 'Andy' });
    assert.match(rows[0], /output\.log/);
    assert.deepEqual([rows[1], rows[20]], ['row 30', 'row 49']);
    assert.match(rows.at(-2), /said: hi$/);
    assert.match(rows.at(-1), /dig\(n: 3\) running$/);

    for (const output of [false, true]) {
        const followed = [];
        let end;
        const following = runCommand('logs', { url: server.url, bot: 'Andy', follow: true, output, print: text => followed.push(...text.split('\n')), until: new Promise(resolve => { end = resolve; }) });
        await until(() => followed.length);
        bot.emit('bot-log', { id: 'a.3', at: 0, type: 'heard', from: 'Steve', text: output ? 'again' : 'hello' });
        bot.emit('bot-log', { id: 'a.2', at: 0, type: 'tool', name: 'dig', args: { n: 3 }, status: 'ok', text: 'Dug.' });
        appendFileSync(file, `more ${output}\n`);
        await until(() => followed.at(-1) === (output ? 'more true' : ''), output ? 3000 : 150);
        end();
        assert.equal(await following, 0);
        if (output) assert.deepEqual(followed.slice(-2), ['more false', 'more true']);
        else assert.deepEqual(followed.slice(-2).map(row => row.slice(10)), ['Steve: hello', 'dig(n: 3) ok: Dug.']);
    }
});

test('all that a bot prints is followed, however much comes at once', async t => {
    const server = await pageServer(t), followed = [];
    await server.bot('Andy');
    mkdirSync(path.join(server.dir, 'Andy'), { recursive: true });
    const file = path.join(server.dir, 'Andy', 'output.log');
    writeFileSync(file, 'first\nhalf a ');
    let end;
    const following = runCommand('logs', { url: server.url, bot: 'Andy', follow: true, output: true, print: text => followed.push(...text.split('\n')), until: new Promise(resolve => { end = resolve; }) });
    await until(() => followed.length);
    assert.deepEqual(followed, ['first']);
    const rows = Array.from({ length: 3000 }, (_, i) => `row ${i} of many`);
    appendFileSync(file, `row\n${rows.join('\n')}\n`);
    await until(() => followed.at(-1) === rows.at(-1), 5000);
    end();
    assert.equal(await following, 0);
    assert.deepEqual(followed, ['first', 'half a row', ...rows]);
});

test('with nothing running, or without the token it wants, it says so', async t => {
    assert.match((await run(t, 'http://127.0.0.1:1', 'status')).rows[0], /^!No MindServer answers at .* Is Mindcraft running\?/);
    process.env.MINDCRAFT_CONTROL_TOKEN = 'a-token-for-the-test';
    t.after(() => { delete process.env.MINDCRAFT_CONTROL_TOKEN; });
    const server = await pageServer(t);
    assert.match((await run(t, server.url, 'status')).rows[0], /control token: set MINDCRAFT_CONTROL_TOKEN/);
    assert.deepEqual(await run(t, server.url, 'status', { token: 'a-token-for-the-test' }), { code: 0, rows: ['No bots.'] });
});

test('a line of the log reads as a row, and what was added to a file since is read alone', () => {
    assert.match(rowOf({ at: 0, type: 'job', status: 'done', text: 'Get wood\nten logs' }), /^\d\d:\d\d:\d\d {2}job done: Get wood\n {10}ten logs$/);
    const file = path.join(tempDir('end-of-'), 'log');
    writeFileSync(file, 'one\ntwo\n');
    assert.deepEqual(endOf(file, 100, 4), { text: 'two\n', size: 8 });
    assert.deepEqual(endOf(file, 100, 90), { text: 'one\ntwo\n', size: 8 }, 'a file that was started over');
    assert.deepEqual(endOf(file, 5), { text: 'two\n', size: 8 }, 'its end alone');
    writeFileSync(file, 'one\ntwo\nthr');
    assert.deepEqual(endOf(file, 5, 0), { text: 'one\n', size: 4 }, 'more than fits: the first of it, and where to go on');
    assert.deepEqual(endOf(file, 100, 4), { text: 'two\n', size: 8 }, 'a line that is still being written waits for its end');
    assert.deepEqual(endOf(file, 100, 8), { text: '', size: 8 });
    assert.deepEqual(endOf(file, 100), { text: 'one\ntwo\nthr', size: 8 }, 'the end of it shows that line, and goes on from its start');
    writeFileSync(file, 'ééééé');
    assert.deepEqual(endOf(file, 5, 0), { text: 'éé', size: 4 }, 'a line longer than one read comes in pieces, of whole characters');
});
