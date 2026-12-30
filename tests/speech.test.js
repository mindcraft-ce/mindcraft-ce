// The bot's voice (src/agent/speak.js, with the `speak` setting on): whatever it says in chat it says aloud.
import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { setSettings } from '../src/agent/settings.js';
import { Agent } from '../src/agent/agent.js';
import { serverProxy } from '../src/agent/mindserver_proxy.js';

/** Stands in for the programs that speak: each one started is kept, with what it was to say, and ends at once. */
function listen(t) {
    const spoken = [];
    t.mock.method(childProcess, 'spawn', (_program, args, options) => {
        const player = Object.assign(new EventEmitter(), { kill() {} });
        spoken.push(options.env.MINDCRAFT_TTS_TEXT ?? args.at(-1));
        setImmediate(() => player.emit('exit', 0));
        return player;
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); setSettings({}); });
    return spoken;
}

function speakingAgent(t, settings) {
    setSettings({ only_chat_with: [], chat_ingame: true, speak: true, language: 'en', ...settings });
    t.mock.method(serverProxy, 'getSocket', () => ({ emit() {} }));
    const agent = new Agent();
    agent.name = 'Voice';
    agent.prompter = { profile: { speak_model: 'system' } };
    agent.bot = { supportFeature: () => false, chat() {}, whisper() {} };
    return agent;
}

for (const only_chat_with of [[], ['Ann']]) {
    test(`what the bot says is spoken aloud${only_chat_with.length ? ' when it talks to named players alone' : ''}`, async t => {
        const spoken = listen(t);
        await speakingAgent(t, { only_chat_with }).openChat('Hello there');
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.deepEqual(spoken, ['Hello there']);
    });
}
