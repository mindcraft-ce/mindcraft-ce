import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryBank } from '../src/agent/memory_bank.js';
import { Agent } from '../src/agent/agent.js';
import { setSettings } from '../src/agent/settings.js';
import { serverProxy } from '../src/agent/mindserver_proxy.js';

test('MemoryBank rejects prototype keys and only exposes its own saved places', () => {
    const memory = new MemoryBank();
    memory.rememberPlace('__proto__', 1, 2, 3);
    memory.rememberPlace('constructor', 4, 5, 6);
    memory.rememberPlace('home', 7, 8, 9);
    assert.equal(memory.recallPlace('__proto__'), undefined);
    assert.equal(memory.recallPlace('constructor'), undefined);
    assert.equal(memory.recallPlace('push'), undefined);
    assert.deepEqual(memory.recallPlace('home'), [7, 8, 9]);
    assert.equal(memory.getKeys(), 'home');

    memory.loadJson(JSON.parse('{"__proto__":[1,2,3],"constructor":[4,5,6],"home":[7,8,9]}'));
    assert.deepEqual(memory.getKeys(), 'home');
    assert.deepEqual(memory.getJson(), { home: [7, 8, 9] });
    assert.equal(Object.getPrototypeOf(memory.memory), null);
});

test('max_ingame_chat_chars falls back to 1000 for older saved settings without the key', async t => {
    setSettings({ only_chat_with: [], chat_ingame: true, speak: false, language: 'en', max_ingame_chat_chars: undefined });
    const outputs = [];
    t.mock.method(serverProxy, 'getSocket', () => ({ emit: (...args) => outputs.push(args) }));
    const agent = new Agent();
    agent.name = 'OldSettingsBot';
    const sent = [];
    agent.bot = { supportFeature: () => false, chat: message => sent.push(message) };
    const full = 'x'.repeat(1200);
    await agent.openChat(full);
    assert.equal(sent[0].length, 1000);
    assert.ok(sent[0].endsWith('...'));
    assert.equal(outputs.find(args => args[0] === 'bot-output')[2], full);
    setSettings({});
});
