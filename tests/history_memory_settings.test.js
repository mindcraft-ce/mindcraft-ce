import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import { History } from '../src/agent/history.js';
import { Prompter } from '../src/models/prompter.js';

const spec = JSON.parse(readFileSync(new URL('../src/mindcraft/public/settings_spec.json', import.meta.url), 'utf8'));

const root = process.cwd();
const temporary = mkdtempSync(path.join(tmpdir(), 'mindcraft-history-memory-settings-'));
test.before(() => process.chdir(temporary));
test.after(() => {
    process.chdir(root);
    setSettings({});
    rmSync(temporary, { recursive: true, force: true });
});

function historyWithSummary(summary, settings = {}) {
    setSettings({ max_messages: 15, max_memory_chars: 4000, ...settings });
    const agent = {
        name: 'HistoryTest',
        prompter: { promptMemSaving: async () => summary },
        self_prompter: { state: 'stopped', isStopped: () => true },
    };
    return new History(agent);
}

test('memory and view distance settings have matching defaults in settings.js and the UI spec', () => {
    assert.equal(rootSettings.max_memory_chars, 4000);
    assert.equal(rootSettings.bot_view_distance, 8);
    assert.equal(rootSettings.max_messages, 15, 'CE keeps its 15-message default');
    for (const key of ['max_memory_chars', 'bot_view_distance']) {
        assert.equal(spec[key].type, 'number', key);
        assert.equal(spec[key].default, rootSettings[key], key);
    }
});

test('a memory summary of the length that was asked for is kept whole', async () => {
    const history = historyWithSummary('x'.repeat(4000));
    assert.equal(history.max_memory_chars, 4000);
    const summary = await history.summarizeMemories([]);
    assert.equal(summary.length, 4000);
});

test('a summary that overshoots a little is kept whole too', async () => {
    const history = historyWithSummary('x'.repeat(5500));
    const summary = await history.summarizeMemories([]);
    assert.equal(summary.length, 5500);
});

test('a summary far over the limit is cut off and says so', async () => {
    const history = historyWithSummary('x'.repeat(9000));
    const summary = await history.summarizeMemories([]);
    assert.ok(summary.startsWith('x'.repeat(6000) + '...'));
    assert.match(summary, /Memory truncated to 6000 chars/);
});

test('the limit comes from the max_memory_chars setting', async () => {
    const history = historyWithSummary('x'.repeat(2000), { max_memory_chars: 1000 });
    assert.equal(history.max_memory_chars, 1000);
    const summary = await history.summarizeMemories([]);
    assert.match(summary, /Memory truncated to 1500 chars/);
});

test('an empty or whitespace summary fails, keeping the old memory and the turns', async t => {
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'error', () => {});
    for (const empty of ['', '   \n\t ']) {
        const history = historyWithSummary(empty);
        history.memory = 'what I knew before';
        await assert.rejects(history.summarizeMemories([]), /empty/);
        assert.equal(history.memory, 'what I knew before');

        history.max_messages = 2;
        history.summary_chunk_size = 1;
        await history.add('Player', 'hello');
        await history.add('Andy', 'hi');
        await history.compacting;
        assert.equal(history.memory, 'what I knew before');
        assert.equal(history.turns.length, 2);
    }
});

test('history compacts 75% of max_messages instead of a fixed five messages', () => {
    setSettings({ max_messages: 15, max_memory_chars: 4000 });
    assert.equal(new History({ name: 'ChunkTest' }).summary_chunk_size, 11);
    setSettings({ max_messages: 20 });
    assert.equal(new History({ name: 'ChunkTest' }).summary_chunk_size, 15);
    setSettings({});
    const fallback = new History({ name: 'ChunkTest' });
    assert.equal(fallback.max_messages, 15);
    assert.equal(fallback.summary_chunk_size, 11);
    assert.equal(fallback.max_memory_chars, 4000);
});

test('the saving_memory templates use $MAX_MEMORY_CHARS and render the configured value', async () => {
    const cases = [
        ['native tools XML', {}],
        ['legacy JSON', { use_function_calling: false }],
        ['legacy XML', { use_function_calling: false, prompt_format: 'xml' }],
    ];
    for (const [label, profile] of cases) {
        setSettings({ base_profile: 'assistant', num_examples: 0, max_memory_chars: 1234 });
        const agent = {
            name: 'PromptTest',
            history: { memory: 'old-memory', max_memory_chars: 1234 },
            blocked_actions: [],
        };
        const prompter = new Prompter(agent, { name: 'PromptTest', model: 'ollama/test', cooldown: 0, ...profile });
        assert.match(prompter.profile.saving_memory, /\$MAX_MEMORY_CHARS/, label);
        assert.doesNotMatch(prompter.profile.saving_memory, /500 characters/, label);
        const rendered = await prompter.replaceStrings(
            prompter.profile.saving_memory, null, null, [{ role: 'user', content: 'hi' }]);
        assert.match(rendered, /1234/, label);
        assert.doesNotMatch(rendered, /\$MAX_MEMORY_CHARS/, label);
        assert.match(rendered, /old-memory/, label);
    }
});

test('initBot asks the server for the configured view distance, and 0 keeps mineflayer default', async t => {
    t.mock.method(console, 'log', () => {});
    const mc = await import('../src/utils/mcdata.js');
    async function botWith(settings) {
        setSettings({ ...rootSettings, host: '127.0.0.1', port: 1, auth: 'offline', ...settings });
        const bot = mc.initBot('ViewDistanceTest');
        bot.on('error', () => {});
        bot.end();
        // mineflayer injects its plugins a tick after createBot
        await new Promise(resolve => setTimeout(resolve, 0));
        return bot.settings.viewDistance;
    }
    assert.equal(await botWith({ bot_view_distance: 8 }), 8);
    assert.equal(await botWith({ bot_view_distance: 6 }), 6);
    assert.equal(await botWith({ bot_view_distance: 0 }), 'far');
    const olderSettings = { ...rootSettings };
    delete olderSettings.bot_view_distance;
    setSettings({ ...olderSettings, host: '127.0.0.1', port: 1, auth: 'offline' });
    const bot = mc.initBot('ViewDistanceTest');
    bot.on('error', () => {});
    bot.end();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(bot.settings.viewDistance, 8, 'older settings without the key use the new default');
});
