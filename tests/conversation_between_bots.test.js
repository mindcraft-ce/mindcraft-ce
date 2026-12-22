// Conversations between bots, from start to end, with the real agents on both sides and a stand-in for the MindServer
// between them. What is checked is what each side knows, and how many times a model is asked: a conversation that is
// over must cost nothing more, on either side, whichever way each bot calls its tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import { call, startTalk } from './helpers/talking_agents.js';

// Well past the first two prompts of a bot that waits for an answer (30 s, then 60 s).
const LONG = 100000;
const start = (name, message) => call('startConversation', { player_name: name, message });
const end = name => call('endConversation', { player_name: name });
const asked = async agent => (await agent.state()).calls.length;
// One turn of a goal, and how many times a goal has prompted the bot.
const WORKS = [{ calls: [call('stats')] }, 'Working on it.'];
const promptedByGoal = async agent => (await agent.state()).calls.filter(c => /self-prompting with the goal/.test(c.about)).length;

/** Lets time go by and checks that no model is asked in it, that nobody is in a conversation, and that nothing is sent. */
async function assertOver(talk, ms = LONG) {
    const before = {};
    for (const [name, agent] of Object.entries(talk.agents)) if (agent.running) before[name] = await agent.state();
    const messages = talk.messages.length;
    await talk.pass(ms, 500);
    for (const [name, state] of Object.entries(before)) {
        const now = await talk[name].state();
        assert.deepEqual(state.talkingTo, [], `${name} is in no conversation`);
        assert.deepEqual(now.calls.slice(state.calls.length), [], `no model is asked for ${name}`);
    }
    assert.equal(talk.messages.length, messages, 'nothing more is sent');
}
const knowsItEnded = (state, name) => state.history.some(line => line.startsWith('system: ') && line.includes(name) && /ended/.test(line));

// How each kind of bot opens and ends a conversation, as its model writes it.
const OPENS = {
    native: other => [{ calls: [start(other, 'Hi, how much iron do you have?')] }, 'Asked.'],
    text: other => [`!startConversation("${other}", "Hi, how much iron do you have?")`],
    brain: other => [{ calls: [call('directTask', { objective: `Ask ${other} about iron` })] }, { calls: [start(other, 'Hi, how much iron do you have?')] },
        { calls: [call('taskDone', { summary: 'Asked.' })] }, { calls: [call('wait')] }],
};
const ENDS = {
    native: other => [{ text: 'Thanks, bye!', calls: [end(other)] }, 'We are done.'],
    text: other => [`Thanks, bye! !endConversation("${other}")`, 'We are done.'],
    brain: other => [{ calls: [call('directTask', { objective: `End the conversation with ${other}` })] }, { calls: [end(other)] },
        { calls: [call('taskDone', { summary: 'Done.' })] }, { calls: [call('wait')] }],
};
const ANSWERS = { native: ['Ten ingots.'], text: ['Ten ingots.'], brain: [{ calls: [call('say', { message: 'Ten ingots.' })] }] };

for (const mode of ['native', 'text', 'brain']) for (const other of ['native', 'text', 'brain']) {
    test(`a ${mode} bot that ends a conversation with a ${other} bot: both know, and no model is asked again`, async t => {
        const talk = await startTalk(t, {
            Andy: { mode, replies: [...OPENS[mode]('Bob'), ...ENDS[mode]('Bob')] },
            Bob: { mode: other, replies: ANSWERS[other] },
        });
        await talk.Andy.tell('Steve', 'ask Bob how much iron he has');
        await talk.pass(4000);
        const bob = await talk.Bob.state();
        assert.ok(bob.calls.some(c => /how much iron/.test(c.about)), 'Bob was asked');
        assert.ok(knowsItEnded(bob, 'Andy'), `Bob knows: ${bob.history.join(' | ')}`);
        assert.equal(bob.calls.length, 1, 'Bob answered once, and the goodbye not at all');
        if (other === 'brain') assert.ok(bob.brain.some(line => /Andy.*ended|ended.*Andy/.test(line)), 'Bob\'s Brain knows');
        assert.equal(talk.messages.filter(m => m.end).length, 1, 'one ending is sent');
        await assertOver(talk);
    });
}

test('a text bot that does not show its commands in chat still tells the other that it ended', async t => {
    for (const show_command_syntax of ['shortened', 'none']) {
        const talk = await startTalk(t, {
            Andy: { mode: 'text', settings: { show_command_syntax }, replies: [...OPENS.text('Bob'), ...ENDS.text('Bob')] },
            Bob: { mode: 'text', replies: ANSWERS.text },
        });
        await talk.Andy.tell('Steve', 'ask Bob how much iron he has');
        await talk.pass(4000);
        assert.ok(knowsItEnded(await talk.Bob.state(), 'Andy'));
        await assertOver(talk);
    }
});

test('an ending written into plain text by a bot on native tools ends the conversation on both sides', async t => {
    const talk = await startTalk(t, {
        Andy: { replies: [...OPENS.native('Bob'), 'Thanks, bye! !endConversation("Bob")'] }, Bob: { replies: ANSWERS.native },
    });
    await talk.Andy.tell('Steve', 'ask Bob how much iron he has');
    await talk.pass(4000);
    await assertOver(talk);
});

test('a message that ends another conversation does not end this one', async t => {
    const talk = await startTalk(t, { Andy: { mode: 'text', replies: ['Carl is no help. !endConversation("Carl")', '\t'] }, Bob: { mode: 'text', replies: ['Did you ask Carl?', '\t'] } });
    await talk.Andy.run('!startConversation', 'Bob', 'Where is iron?');
    await talk.pass(6000);
    assert.equal(talk.messages.some(m => m.end), false);
    assert.deepEqual((await talk.Bob.state()).talkingTo, ['Andy']);
});

test('an ending is taken at once by a bot that is busy, with the words that came before it', async t => {
    const talk = await startTalk(t, { Andy: {}, Bob: { mode: 'text' } });
    await talk.Bob.keepBusy('action:collectBlocks');
    await talk.Andy.run('!startConversation', 'Bob', 'Meet me at the spawn.');
    await talk.pass(1000);
    await talk.Andy.run('!endConversation', 'Bob');
    await talk.pass(500);
    const bob = await talk.Bob.state();
    assert.deepEqual(bob.talkingTo, []);
    assert.ok(bob.history.some(line => /ended/.test(line) && /Meet me at the spawn/.test(line)), 'what was still waiting is kept');
    await talk.Bob.keepBusy(null);
    await assertOver(talk);
});

test('a player takes a bot out of a conversation: the other bot is told', async t => {
    const talk = await startTalk(t, {
        Andy: { replies: [...OPENS.native('Bob'), { calls: [end('Bob')] }, 'On my way, Steve.'] }, Bob: { replies: ['Let me look...'] },
    });
    await talk.Andy.tell('Steve', 'ask Bob how much iron he has');
    await talk.Andy.keepBusy('action:goToPlayer'); // so that Bob's answer is not taken up
    await talk.pass(1000);
    await talk.Andy.keepBusy(null);
    await talk.Andy.tell('Steve', 'forget Bob, come here');
    await talk.pass(1000);
    assert.ok(knowsItEnded(await talk.Bob.state(), 'Andy'));
    await assertOver(talk);
});

test('a bot told to be quiet ends its conversation, and the other bot is told', async t => {
    const talk = await startTalk(t, { Andy: { replies: [] }, Bob: { replies: [] } });
    await talk.Andy.run('!startConversation', 'Bob', 'Hello');
    await talk.Andy.tell('Steve', '!stfu');
    await talk.pass(100);
    assert.ok(knowsItEnded(await talk.Bob.state(), 'Andy'));
    await assertOver(talk);
});

test('a goal paused for a conversation goes on once the other bot has ended it', async t => {
    const talk = await startTalk(t, { Andy: {}, Bob: { replies: [...WORKS, 'Hi.', ...WORKS] } });
    await talk.Bob.run('!goal', 'build a house');
    await talk.pass(100);
    assert.equal(await promptedByGoal(talk.Bob), 1);
    await talk.Andy.run('!startConversation', 'Bob', 'Hello');
    await talk.pass(10000);
    assert.equal(await promptedByGoal(talk.Bob), 1, 'the goal waits');
    await talk.Andy.run('!endConversation', 'Bob');
    await talk.pass(6000);
    assert.equal(await promptedByGoal(talk.Bob), 2, 'the goal goes on');
});

test('a bot whose partner goes away is told once, and does not wait on it', async t => {
    const talk = await startTalk(t, { Andy: { replies: ['Bob is gone, so I am done here.'] }, Bob: {} });
    await talk.Bob.keepBusy('action:collectBlocks');
    await talk.Andy.run('!startConversation', 'Bob', 'Hello');
    await talk.pass(1000);
    await talk.Bob.stop();
    await talk.pass(12000);
    const andy = await talk.Andy.state();
    assert.deepEqual(andy.calls.map(c => c.about), ['system: Bob disconnected, conversation has ended.']);
    await assertOver(talk);
});

test('a bot in a conversation turns a third one away, each time it asks, and goes on with its own', async t => {
    const talk = await startTalk(t, { Andy: { replies: ['Hello Bob.'] }, Bob: {}, Carl: {} });
    await talk.Bob.run('!startConversation', 'Andy', 'Hello Andy.');
    await talk.pass(1000);
    await talk.Bob.keepBusy('action:collectBlocks'); // Bob takes his time, and Andy waits
    for (let time = 1; time <= 2; time++) {
        await talk.Carl.run('!startConversation', 'Andy', 'Hi, it is Carl.');
        await talk.pass(500);
        const carl = await talk.Carl.state();
        assert.deepEqual(carl.talkingTo, [], `Carl is told the ${time === 1 ? 'first' : 'second'} time`);
        assert.equal(carl.history.filter(line => /ended.*talking to someone else/.test(line)).length, time);
        assert.equal(carl.calls.length, 0);
    }
    assert.deepEqual((await talk.Andy.state()).talkingTo, ['Bob']);
});

test('a bot goes on waiting for the one it talks to after it turned a third one away', async t => {
    const talk = await startTalk(t, { Andy: { replies: ['Bob?'] }, Bob: {}, Carl: {} });
    await talk.Bob.keepBusy('action:collectBlocks');
    await talk.Andy.run('!startConversation', 'Bob', 'Hello Bob.');
    await talk.pass(1000);
    await talk.Carl.run('!startConversation', 'Andy', 'Hi, it is Carl.');
    await talk.pass(33000, 500);
    assert.match((await talk.Andy.state()).calls.at(-1)?.about ?? 'not asked', /Bob hasn't responded in 30 seconds/);
});

test('turning a third bot away does not make a bot wait for an answer from the one it talks to', async t => {
    const talk = await startTalk(t, { Andy: { mode: 'text', settings: { max_commands: 1 }, replies: ['\t'] }, Bob: {}, Carl: {} });
    await talk.Bob.run('!startConversation', 'Andy', 'Wait here until I call.');
    await talk.pass(1000);
    await talk.Bob.keepBusy('action:collectBlocks');
    const before = await asked(talk.Andy);
    await talk.Carl.run('!startConversation', 'Andy', 'Hi, it is Carl.');
    await talk.pass(40000, 500);
    assert.equal(await asked(talk.Andy), before);
});

test('a bot that comes back knowing nothing of the conversation it is in goes on with its goal once that ends', async t => {
    const talk = await startTalk(t, { Andy: {}, Bob: { replies: [...WORKS, 'Yes.', ...WORKS] } });
    await talk.Bob.run('!goal', 'build a house');
    await talk.pass(100);
    // Andy goes on with a conversation that Bob, started again without his memory, never saw begin.
    await talk.Bob.hear('Andy', { message: 'Still there?', start: false, end: false });
    await talk.pass(1000);
    assert.deepEqual([await promptedByGoal(talk.Bob), (await talk.Bob.state()).talkingTo], [1, ['Andy']]);
    await talk.Bob.hear('Andy', { message: '!endConversation("Bob")', start: false, end: true });
    await talk.pass(6000);
    assert.equal(await promptedByGoal(talk.Bob), 2);
});

test('a bot that restarts in a conversation takes it up again, though the other had given it up', async t => {
    const talk = await startTalk(t, { Andy: { replies: ['He left.', 'Welcome back!'] }, Bob: {} });
    await talk.Bob.keepBusy('action:collectBlocks');
    await talk.Andy.run('!startConversation', 'Bob', 'Hello');
    await talk.pass(1000);
    await talk.Bob.stop();
    await talk.pass(12000);
    assert.deepEqual((await talk.Andy.state()).talkingTo, []);
    await talk.start('Bob', { replies: ['I am back, Andy.', '\t'], save: { last_sender: 'Andy' } });
    await talk.pass(1000);
    const andy = await talk.Andy.state();
    assert.deepEqual(andy.talkingTo, ['Bob']);
    assert.match(andy.calls.at(-1).about, /I am back, Andy/, 'Andy hears him');
    assert.ok((await talk.Bob.state()).history.some(line => /Welcome back!/.test(line)), 'and answers');
    await talk.Bob.run('!endConversation', 'Andy');
    await talk.pass(100);
    await assertOver(talk);
});

test('a bot asked to speak up after a long wait speaks to the one it waits for', async t => {
    const talk = await startTalk(t, { Andy: { replies: ['Bob, are you there?'] }, Bob: { replies: [] } });
    await talk.Bob.keepBusy('action:collectBlocks');
    await talk.Andy.run('!startConversation', 'Bob', 'Hello');
    await talk.pass(33000, 500);
    assert.deepEqual(talk.messages.map(m => m.message), ['Hello', 'Bob, are you there?']);
});

test('bots whose requests fail do not go on telling each other so', async t => {
    // On native tools a request that fails is an error; on text commands the provider gives these words for an answer.
    for (const [mode, other] of [['native', 'native'], ['brain', 'native'], ['text', 'text']]) {
        const failing = mode === 'text' ? Array(100).fill('My brain disconnected, try again.') : [];
        const talk = await startTalk(t, { Andy: { mode, replies: failing }, Bob: { mode: other, replies: failing } });
        await talk.Andy.run('!startConversation', 'Bob', 'Hello');
        await talk.pass(20000);
        assert.equal(await asked(talk.Bob), 1, `${other}: the hello is all Bob is asked about`);
        assert.equal(await asked(talk.Andy), 0, mode);
        const { said } = await talk.Bob.state();
        assert.equal(said.length, 1, 'it is said in chat, once');
        assert.match(said[0], /trouble|disconnected/);
    }
});
