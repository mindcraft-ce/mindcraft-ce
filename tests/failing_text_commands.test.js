// An answer on text commands ends when its commands get the bot nowhere, however many commands it may use.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startTalk } from './helpers/talking_agents.js';

const STUCK = /stuck repeating the same step/;
/** A bot on text commands with no limit on them, whose model says these things in turn. */
const textBot = replies => ({ mode: 'text', settings: { max_commands: -1, show_command_syntax: 'none' }, replies });
const times = (count, reply) => Array(count).fill(reply);

for (const [what, reply, result] of [
    ['that lacks what it needs', '!endConversation', /was given 0 args/],
    ['that does not exist', '!strike("zombie")', /!strike does not exist/],
    ['that comes to the same thing each time', '!endConversation("Carl")', /Not in conversation with Carl/],
]) test(`a command ${what}, given over and over, is warned of and then ends the answer`, async t => {
    const { Andy } = await startTalk(t, { Andy: textBot(times(12, reply)) });
    await Andy.tell('Steve', 'Say goodbye to Carl.');
    const { calls, history, said } = await Andy.state();
    assert.ok(calls.length <= 5, `asked ${calls.length} times`);
    assert.equal(history.filter(line => result.test(line)).length, calls.length);
    assert.equal(history.filter(line => line.startsWith('system: ') && !result.test(line)).length, 1, 'one warning');
    assert.equal(said.length, 1, 'Steve is told');
    assert.match(said[0], STUCK);
    assert.match(history.at(-1), STUCK, 'and the model knows what it said');
});

test('a question between the tries does not start the count again, nor do other words that name the command', async t => {
    const tries = ['!strike("zombie")', '!help', 'I will !strike it now. !strike("zombie")', '!help', 'Again: !strike("zombie")', '!help'];
    const { Andy } = await startTalk(t, { Andy: textBot([...tries, ...tries]) });
    await Andy.tell('Steve', 'Kill that zombie.');
    const { calls, said } = await Andy.state();
    assert.equal(calls.length, 5, 'ended at the third failure');
    assert.match(said[0], STUCK);
});

test('commands that change nothing end the answer too, each different from the last', async t => {
    const { Andy } = await startTalk(t, { Andy: textBot(Array.from({ length: 30 }, (_, i) => `!strike("zombie ${i}")`)) });
    await Andy.tell('Steve', 'Kill the zombies.');
    const { calls, said } = await Andy.state();
    assert.equal(calls.length, 20);
    assert.match(said[0], /not making progress/);
});

test('an answer that corrects itself goes on to its end', async t => {
    const { Andy } = await startTalk(t, { Andy: textBot([...times(3, '!endConversation'), '!endConversation("Carl")', 'He was not here.']) });
    await Andy.tell('Steve', 'Say goodbye to Carl.');
    assert.deepEqual((await Andy.state()).said, ['He was not here.']);
});

test('a goal whose turn ended like that waits, and its next turn is told why; nothing is said', async t => {
    const talk = await startTalk(t, { Andy: textBot([...times(5, '!strike("tree")'), '\t', '\t']) });
    await talk.Andy.run('!goal', 'get wood');
    const before = (await talk.Andy.state()).calls.length;
    assert.ok(before <= 5, `asked ${before} times`);
    await talk.pass(3000);
    const { calls, said } = await talk.Andy.state();
    assert.match(calls[before].about, /previous attempt stalled because you repeated the same tool call/);
    assert.deepEqual(said, []);
});

test('another bot is not told, since it would answer: it is said in open chat', async t => {
    const talk = await startTalk(t, { Andy: textBot(times(12, '!strike("zombie")')), Bob: textBot(['!startConversation("Andy", "Kill that zombie.")']) });
    await talk.Bob.tell('Steve', 'Have Andy kill that zombie.');
    await talk.pass(4000);
    const { said } = await talk.Andy.state();
    assert.equal(said.filter(words => STUCK.test(words)).length, 1);
    assert.deepEqual(talk.messages.filter(sent => sent.from === 'Andy'), []);
});
