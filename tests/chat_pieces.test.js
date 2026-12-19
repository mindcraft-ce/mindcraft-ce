// mineflayer's bot.chat sends a message that doesn't start with '/' in pieces, one per line and each line
// cut every 256 characters (100 before 1.11), and minecraft-protocol sends any piece that starts with '/' as
// a command. What the bot says in chat must never run a command partway through.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Agent } from '../src/agent/agent.js';
import { serverProxy } from '../src/agent/mindserver_proxy.js';
import { setSettings } from '../src/agent/settings.js';
import { keepChatPiecesPlain } from '../src/utils/text.js';

// The pieces mineflayer's chatWithHeader sends for bot.chat(message), with the length limit it uses.
function piecesOf(message, limit = 256) {
    if (message.startsWith('/')) return [message];
    const pieces = [];
    for (const line of message.split('\n')) {
        for (let i = 0; i < line.length; i += limit) pieces.push(line.substring(i, i + limit));
    }
    return pieces;
}

// The pieces a server runs as commands. Java servers before 1.19 trim a chat message before they look for
// the '/', so a piece that starts with spaces and then '/' counts too.
const commandsIn = (message, limit) => piecesOf(message, limit).filter(piece => piece.trimStart().startsWith('/'));

test('a slash that would start a later piece of a long message is swapped for one that runs nothing', () => {
    const message = 'a'.repeat(256) + '/give @s diamond 64';
    assert.deepEqual(commandsIn(message), ['/give @s diamond 64'], 'mineflayer would run it as it stands');
    const kept = keepChatPiecesPlain(message);
    assert.deepEqual(commandsIn(kept), []);
    assert.equal(kept, 'a'.repeat(256) + '∕give @s diamond 64', 'only that slash changes, and nothing is added');
});

test('a slash after spaces at a cut is swapped too, as older servers trim the spaces off', () => {
    const message = 'b'.repeat(256) + '  /op Steve ' + 'c'.repeat(244) + '/stop';
    assert.deepEqual(commandsIn(message), ['  /op Steve ' + 'c'.repeat(244), '/stop']);
    const kept = keepChatPiecesPlain(message);
    assert.deepEqual(commandsIn(kept), []);
    assert.equal(kept.length, message.length, 'the cuts stay where they were');
});

test('a line of its own that starts with a slash is kept as chat, and the cuts start over on each line', () => {
    const kept = keepChatPiecesPlain('ok\n/give @s tnt\n' + 'd'.repeat(256) + '/kill @a\n /op me');
    assert.deepEqual(commandsIn(kept), []);
    assert.deepEqual(kept.split('\n').filter((_, i) => i !== 2), ['ok', '∕give @s tnt', ' ∕op me']);
});

test('the shorter pieces of old versions are cut the same way', () => {
    const message = 'e'.repeat(100) + '/tp 0 300 0';
    assert.deepEqual(commandsIn(keepChatPiecesPlain(message, 256), 100), ['/tp 0 300 0']);
    assert.deepEqual(commandsIn(keepChatPiecesPlain(message, 100), 100), []);
});

test('a slash-led line remains chat, and ordinary short chat is unchanged', () => {
    assert.equal(keepChatPiecesPlain('/say hello'), '∕say hello');
    for (const message of ['hello there', 'see 1/2 of the field', '']) {
        assert.equal(keepChatPiecesPlain(message), message);
    }
});

test('openChat never sends a command out of a long reply', async t => {
    setSettings({ only_chat_with: [], chat_ingame: true, speak: false, language: 'en' });
    t.mock.method(serverProxy, 'getSocket', () => ({ emit() {} }));
    const sent = [];
    const agent = new Agent();
    agent.name = 'Andy';
    agent.bot = {
        supportFeature: () => false,
        chat: message => sent.push(...piecesOf(message)),
    };
    await agent.openChat('Sure, here is the plan. ' + 'g'.repeat(232) + '/give @s diamond_block 64');
    await agent.openChat('Sure, here is the plan. ' + 'g'.repeat(232) + ' /op Steve');
    await agent.openChat('/say hello');
    assert.ok(sent.length >= 5, 'the long replies go in pieces');
    assert.match(sent.at(-1), /^∕say hello/);
    assert.deepEqual(sent.filter(piece => piece.trimStart().startsWith('/')), []);
});
