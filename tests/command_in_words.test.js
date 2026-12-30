// Which command words give: a model on text commands writes sentences round its call, and may name a command in them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { containsCommand, parseCommandMessage, truncCommandMessage, wordsBeforeCommand } from '../src/agent/commands/index.js';
import { startTalk } from './helpers/talking_agents.js';

/** The command read from some words, with its arguments, once what follows it is cut, as the agent does it. */
function read(message) {
    const cut = truncCommandMessage(message), parsed = parseCommandMessage(cut);
    assert.equal(containsCommand(message), containsCommand(cut), 'the cut leaves the same command');
    return typeof parsed === 'string' ? parsed : [parsed.commandName, ...parsed.args];
}

test('a command only spoken of gives way to the call after it', () => {
    const words = 'I will use !goToPlayer to get there. !goToPlayer("Steve", 3) Then I wait.';
    assert.deepEqual(read(words), ['!goToPlayer', 'Steve', 3]);
    assert.equal(truncCommandMessage(words), 'I will use !goToPlayer to get there. !goToPlayer("Steve", 3)');
    assert.equal(wordsBeforeCommand(words), 'I will use !goToPlayer to get there. ');
    assert.deepEqual(read('No need for !attack, he is only lost. !goToPlayer("Steve", 3)'), ['!goToPlayer', 'Steve', 3]);
    assert.deepEqual(read('I could !followPlayer you, or fight.\n!attack zombie 3'), ['!attack', 'zombie', 3], 'a bare call has its arguments too');
    assert.deepEqual(read('That was !fun and !easy. !attack("zombie")'), ['!attack', 'zombie', 1], 'and a word that is no command');
});

test('the first call is the one that counts, whatever is named after it', () => {
    assert.deepEqual(read('!goToPlayer("Steve", 3) then !attack("zombie")'), ['!goToPlayer', 'Steve', 3]);
    assert.deepEqual(read('Let me look at my !inventory first. !attack("zombie")'), ['!inventory'], 'one that takes nothing is a call where it stands');
    assert.deepEqual(read('!followPlayer\n!attack("zombie")'), ['!attack', 'zombie', 1], 'one that lacks what it needs is no call, at the start of a line either');
});

test('a stop is never passed over for a command that is only named', () => {
    assert.deepEqual(read('No more !goToPlayer for now, !stop'), ['!stop']);
    assert.deepEqual(read('!stop and then !attack("zombie")'), ['!stop']);
});

test('a call that is written wrong is told of, and no other one runs in its place', () => {
    assert.match(read('!goToPlayer(Steve, 3)\n!attack("zombie")'), /^Command !goToPlayer was given 0 args/);
    assert.match(read('I would !goToPlayer if I had a map.'), /^Command !goToPlayer was given 0 args/, 'with no call at all the name is taken for one');
    assert.match(read('Use !conjure to get logs.'), /^!conjure is not a command/);
    assert.equal(containsCommand('No command here!'), null);
    assert.equal(wordsBeforeCommand('No command here!'), 'No command here!');
});

test('the agent runs the call, and the player reads all the words before it', async t => {
    const words = 'I will use !endConversation now. !endConversation("Carl")';
    const talk = await startTalk(t, { Andy: { mode: 'text', settings: { show_command_syntax: 'none' }, replies: [`${words} There.`, 'He was not here.'] } });
    await talk.Andy.tell('Steve', 'Say goodbye to Carl.');
    const { said, history } = await talk.Andy.state();
    assert.deepEqual(said, ['I will use !endConversation now.', 'He was not here.']);
    assert.ok(history.includes(`Andy: ${words}`), history.join('\n'));
    assert.ok(history.includes('system: Not in conversation with Carl.'), history.join('\n'));
});
