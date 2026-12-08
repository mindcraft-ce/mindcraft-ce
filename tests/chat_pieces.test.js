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

const commandsIn = (message, limit) => piecesOf(message, limit).filter(piece => piece.startsWith('/'));

test('a slash that would start a later piece of a long message gets a space in front', () => {
    const message = 'a'.repeat(256) + '/give @s diamond 64';
    assert.deepEqual(commandsIn(message), ['/give @s diamond 64'], 'mineflayer would run it as it stands');
    const kept = keepChatPiecesPlain(message);
    assert.deepEqual(commandsIn(kept), []);
    assert.equal(kept.replace(/\s+/g, ''), message.replace(/\s+/g, ''), 'nothing but a space is added');
});

test('every piece is checked, also after a space moved the cuts along', () => {
    // A slash at 256 and another where the next cut lands once the first space is in.
    const message = 'b'.repeat(256) + '/op me ' + 'c'.repeat(248) + '/stop';
    const kept = keepChatPiecesPlain(message);
    assert.deepEqual(commandsIn(kept), []);
    assert.equal(kept.length, message.length + 2);
});

test('a line of its own that starts with a slash is kept as chat, and the cuts start over on each line', () => {
    const kept = keepChatPiecesPlain('ok\n/give @s tnt\n' + 'd'.repeat(256) + '/kill @a');
    assert.deepEqual(commandsIn(kept), []);
    assert.equal(kept.split('\n')[1], ' /give @s tnt');
});

test('the shorter pieces of old versions are cut the same way', () => {
    const message = 'e'.repeat(100) + '/tp 0 300 0';
    assert.deepEqual(commandsIn(keepChatPiecesPlain(message, 256), 100), ['/tp 0 300 0']);
    assert.deepEqual(commandsIn(keepChatPiecesPlain(message, 100), 100), []);
});

test('a message that starts with a slash is sent whole as the command it is, and short chat is unchanged', () => {
    for (const message of ['/tell Alex hi ' + 'f'.repeat(300), 'hello there', 'see 1/2 of the field', '']) {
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
    assert.ok(sent.length >= 2, 'the reply is long enough to go in pieces');
    assert.deepEqual(sent.filter(piece => piece.startsWith('/')), []);
});
