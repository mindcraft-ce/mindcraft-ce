import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AgentProcess, buildAgentArgs } from '../src/process/agent_process.js';
import * as mindcraft from '../src/mindcraft/mindcraft.js';
import { speechEnvironment } from '../src/agent/speak.js';
import { addBrowserViewer } from '../src/agent/vision/browser_viewer.js';
import settings from '../src/agent/settings.js';

const indexHtml = readFileSync(new URL('../src/mindcraft/public/index.html', import.meta.url), 'utf8');

test('AgentProcess argv omits -m for an intentionally empty first message and passes note', () => {
    const empty = buildAgentArgs({ name: 'bot', port: 8080, load_memory: true, init_message: '', count_id: 2, note: 'loaded note' });
    assert.equal(empty.includes('-m'), false);
    assert.equal(empty.includes('-q'), true);
    assert.equal(empty[empty.indexOf('-q') + 1], 'loaded note');
    assert.equal(empty[empty.indexOf('-l') + 1], 'true');
    assert.equal(Number(empty[empty.indexOf('-c') + 1]), 2);
    const none = buildAgentArgs({ name: 'bot', port: 8080, init_message: null });
    assert.equal(none.includes('-m'), false);
    const prompt = buildAgentArgs({ name: 'bot', port: 8080, init_message: 'Hello' });
    assert.equal(prompt[prompt.indexOf('-m') + 1], 'Hello');
});

test('a stopped AgentProcess keeps its initial options for first Connect, not restart wording', () => {
    const process = new AgentProcess('stopped_options', 0, 'token');
    process.count_id = 7;
    process.setInitialOptions({ load_memory: true, init_message: null, note: 'loaded from save' });
    const calls = [];
    process.start = (...args) => { calls.push(args); process.has_started = true; };
    process.forceRestart();
    assert.deepEqual(calls, [[true, null, 7, 'loaded from save']]);
    assert.equal(process.takeRestartMessage(), 'Agent process restarted.');

    // an edited empty first message is explicit null: no default restart wording
    process.restart_message = null;
    assert.equal(process.takeRestartMessage(), null);
    process.restart_message = '';
    assert.equal(process.takeRestartMessage(), '');
});

test('createAgent rejects unsafe names and stores stopped initial options on the process', async () => {
    for (const name of ['../../tmp/escaped', '__proto__', 'constructor', 'prototype', 'a/b', 'bad name']) {
        const result = await mindcraft.createAgent({ profile: { name }, host: '127.0.0.1', port: 1 });
        assert.equal(result.success, false, name);
        assert.match(result.error, /Invalid agent name/);
        assert.equal(mindcraft.getAgentProcess(name), undefined);
    }
    assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);

    const name = 'stopped_opts';
    const result = await mindcraft.createAgent(
        { profile: { name }, host: '127.0.0.1', port: 1, minecraft_version: 'auto', init_message: '' },
        { start: false, load_memory: true, init_message: '', note: 'session note' },
    );
    assert.equal(result.success, true, result.error);
    const process = mindcraft.getAgentProcess(name);
    assert.deepEqual(process.initial_options, { load_memory: true, init_message: '', note: 'session note' });
    const calls = [];
    process.start = (...args) => { calls.push(args); process.has_started = true; };
    await mindcraft.startAgent(name);
    assert.deepEqual(calls, [[true, '', 0, 'session note']]);

    // an edited empty init_message suppresses the default restart prompt
    process.has_started = true;
    process.running = false;
    process.restart_message = undefined;
    mindcraft.setRestartMessage(name, null);
    await mindcraft.startAgent(name);
    assert.equal(calls.at(-1)[1], null);
    mindcraft.destroyAgent(name);
});

test('speech subprocess environment strips MindServer tokens and provider keys but keeps base env', () => {
    const env = speechEnvironment({ MINDCRAFT_TTS_TEXT: 'hello' }, {
        HOME: '/home/bot', PATH: '/usr/bin',
        MINDCRAFT_AGENT_TOKEN: 'agent-secret', MINDCRAFT_CONTROL_TOKEN: 'control-secret',
        OPENAI_API_KEY: 'openai-secret', ANDY_API_KEY: 'andy-secret', ANTHROPIC_AUTH_TOKEN: 'anthropic-secret',
    });
    assert.equal(env.MINDCRAFT_TTS_TEXT, 'hello');
    assert.equal(env.HOME, '/home/bot');
    assert.equal(env.PATH, '/usr/bin');
    for (const key of ['MINDCRAFT_AGENT_TOKEN', 'MINDCRAFT_CONTROL_TOKEN', 'OPENAI_API_KEY', 'ANDY_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) {
        assert.equal(Object.hasOwn(env, key), false, key);
    }
});

test('optional browser viewer reports failures and successes instead of silently advertising a dead port', () => {
    const saved = settings.render_bot_view;
    settings.render_bot_view = true;
    try {
        const reports = [];
        const missing = Object.assign(new Error("Cannot find module 'prismarine-viewer'"), { code: 'MODULE_NOT_FOUND' });
        const failed = addBrowserViewer({}, 0, {
            loadViewer: () => { throw missing; },
            report: status => reports.push(status),
        });
        assert.equal(failed.available, false);
        assert.equal(reports.at(-1).available, false);
        assert.match(reports.at(-1).error, /prismarine-viewer|not installed/i);

        let started = false;
        const ok = addBrowserViewer({}, 1, {
            loadViewer: () => ({ mineflayer: (_bot, options) => { started = options.port === 3001; } }),
            report: status => reports.push(status),
        });
        assert.equal(ok.available, true);
        assert.equal(started, true);
        assert.equal(reports.at(-1).available, true);
    } finally {
        settings.render_bot_view = saved;
    }
});

test('UI uses strict stay, truncates copy names, renders JSON params and derives viewer URL from page location', () => {
    assert.match(indexHtml, /sendCommand\(n, 'stay', \{ type: -1, strict: true \}\)/);
    assert.match(indexHtml, /64 - suffix\.length/);
    assert.match(indexHtml, /window\.location\.protocol/);
    assert.match(indexHtml, /window\.location\.hostname/);
    assert.doesNotMatch(indexHtml, /`http:\/\/localhost:\$\{port\}`/);
    assert.match(indexHtml, /JSON\.parse\(input\.value\)/);
    assert.match(indexHtml, /<textarea \$\{attrs\.join/);
    assert.match(indexHtml, /viewer_available !== false/);
});
