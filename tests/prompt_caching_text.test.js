import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { markTextRequest } from '../src/models/prompt_cache.js';
import { FRESH_HEADING } from '../src/models/prompt_layout.js';
import { Prompter } from '../src/models/prompter.js';
import { setSettings } from '../src/agent/settings.js';

process.env.ANTHROPIC_API_KEY ??= 'test-key-not-used';
const { Claude } = await import('../src/models/claude.js');

// The text path (legacy !command mode) for Claude: the system prompt without the parts that change each
// turn (prompt_layout.js, as for every model), marked for the cache with the conversation so far, and those
// parts sent once after the conversation, past the marker.

const root = process.cwd();
const temporary = mkdtempSync(path.join(tmpdir(), 'mindcraft-prompt-cache-text-'));
test.before(() => process.chdir(temporary));
test.after(() => { process.chdir(root); rmSync(temporary, {recursive: true, force: true}); });
test.beforeEach(() => setSettings({}));

const five = {type: 'ephemeral'};
const markers = pack => JSON.stringify(pack).match(/cache_control/g)?.length || 0;
const textOf = content => typeof content === 'string' ? content : content.map(block => block.text).join('');

function claude() {
    const model = new Claude('claude-test', null, {});
    const packs = [];
    model.anthropic = {messages: {create: pack => {
        packs.push(structuredClone(pack));
        return Promise.resolve({stop_reason: 'end_turn', content: [{type: 'text', text: 'ok'}]});
    }}};
    return {model, packs};
}

test('the system prompt and the last repeated turn are marked; the fresh part comes after, unmarked', () => {
    const body = markTextRequest({system: 'SYSTEM', messages: [
        {role: 'user', content: 'Steve: hi'}, {role: 'assistant', content: 'Hi!'}, {role: 'user', content: 'Steve: get wood'},
    ]}, {fresh: 'CURRENT STATE: hp 20'});
    assert.deepEqual(body.system, [{type: 'text', text: 'SYSTEM', cache_control: five}]);
    assert.deepEqual(body.messages[2].content, [
        {type: 'text', text: 'Steve: get wood', cache_control: five},
        {type: 'text', text: 'CURRENT STATE: hp 20'},
    ]);
    // And the end of the conversation before the bot's latest turn, where the request before put its marker.
    assert.deepEqual(body.messages[0].content, [{type: 'text', text: 'Steve: hi', cache_control: five}]);
    assert.equal(markers(body), 3);
});

const fresh = text => ({role: 'user', content: `${FRESH_HEADING}\n${text}`});

test('Claude\'s text requests repeat the last one up to its marker; the fresh block comes after it', async () => {
    const {model, packs} = claude();
    const turns = [{role: 'user', content: 'Steve: get wood'}];
    await model.sendRequest([...turns, fresh('STATE 1')], 'SYSTEM');
    turns.push({role: 'assistant', content: '!collectBlocks("oak_log", 3)'});
    // The bot's own turn last: the fresh block is a user turn of its own, and closes the request.
    await model.sendRequest([...turns, fresh('STATE 2')], 'SYSTEM');
    turns.push({role: 'system', content: 'collectBlocks: Collected 3 oak_log.'});
    await model.sendRequest([...turns, fresh('STATE 3')], 'SYSTEM');

    const [first, second, third] = packs;
    for (const pack of packs) assert.deepEqual(pack.system, [{type: 'text', text: 'SYSTEM', cache_control: five}]);
    assert.deepEqual(first.messages[0].content.at(-1), {type: 'text', text: `${FRESH_HEADING}\nSTATE 1`});
    assert.deepEqual(first.messages[0].content[0].cache_control, five);
    assert.equal(second.messages.length, 3);
    assert.deepEqual(second.messages.at(-1), {role: 'user', content: `${FRESH_HEADING}\nSTATE 2`});
    assert.equal(second.messages[1].content[0].cache_control.type, 'ephemeral');
    assert.equal(textOf(second.messages[0].content), 'Steve: get wood');
    // The third repeats the second's marked start: the player's turn and the bot's command.
    assert.equal(textOf(third.messages[0].content), 'Steve: get wood');
    assert.equal(textOf(third.messages[1].content), '!collectBlocks("oak_log", 3)');
    assert.equal(textOf(third.messages[2].content.slice(0, 1)), 'SYSTEM: collectBlocks: Collected 3 oak_log.');
    assert.equal(third.messages[2].content.at(-1).text, `${FRESH_HEADING}\nSTATE 3`);
    assert.deepEqual([first, second, third].map(markers), [2, 2, 3], 'the third also marks what came before the bot\'s turn');
    assert.ok(third.messages[0].content[0].cache_control);
});

test('a player turn joined to a marked system note leaves the marked text as it was', async () => {
    const {model, packs} = claude();
    const turns = [{role: 'user', content: 'Steve: get wood'}, {role: 'assistant', content: '!collectBlocks("oak_log", 3)'},
        {role: 'system', content: 'collectBlocks: Collected 3 oak_log.'}];
    await model.sendRequest([...turns, fresh('STATE 1')], 'SYSTEM');
    // Steve types before the bot answers the note: his turn joins the note's message.
    turns.push({role: 'user', content: 'Steve: keep going'});
    await model.sendRequest([...turns, fresh('STATE 2')], 'SYSTEM');
    const [first, second] = packs;
    const note = {type: 'text', text: 'SYSTEM: collectBlocks: Collected 3 oak_log.'};
    assert.deepEqual(first.messages[2].content[0], {...note, cache_control: five}, 'the first request marks the note');
    assert.deepEqual(second.messages[2].content[0], note, 'the second sends the same block, joined by Steve\'s as a block of its own');
    assert.deepEqual(second.messages[2].content[1], {type: 'text', text: 'Steve: keep going', cache_control: five});
});

test('a text request sent once, with no fresh block, carries no marker', async () => {
    const {model, packs} = claude();
    await model.sendRequest([], 'SUMMARIZE THIS');
    await model.sendRequest([{role: 'user', content: 'Steve: hi'}, {role: 'assistant', content: 'Hi!'}], 'SYSTEM');
    for (const pack of packs) assert.equal(markers(pack), 0);
    assert.equal(packs[0].system, 'SUMMARIZE THIS');
    assert.deepEqual(packs[1].messages.at(-1), {role: 'user', content: '_'}, 'a request ending on the bot\'s turn is closed');
});

test('with prompt caching off, the fresh block still comes after the conversation, with no marker', async () => {
    setSettings({prompt_caching: 'off'});
    const {model, packs} = claude();
    await model.sendRequest([{role: 'user', content: 'Steve: hi'}, fresh('STATE')], 'SYSTEM');
    assert.equal(markers(packs[0]), 0);
    assert.equal(packs[0].system, 'SYSTEM');
    assert.deepEqual(packs[0].messages[0].content, [{type: 'text', text: 'Steve: hi'}, {type: 'text', text: `${FRESH_HEADING}\nSTATE`}]);
});

function prompter(model, extraSettings = {}) {
    setSettings({base_profile: 'assistant', num_examples: 0, blocked_actions: [], ...extraSettings});
    const agent = {name: 'TestBot', history: {memory: 'MEMORY TEXT'}, blocked_actions: [], self_prompter: {isStopped: () => true}};
    const p = new Prompter(agent, {name: 'TestBot', model: 'ollama/test', cooldown: 0, use_function_calling: false,
        conversing: 'RULES\nSummarized memory: $MEMORY\n$EXAMPLES\nBegin:'});
    p.chat_model = model;
    p.convo_examples = {createExampleMessage: () => Promise.resolve('EXAMPLE TEXT')};
    p._saveLog = () => Promise.resolve();
    return p;
}

test('the prompter lays out every model\'s text request the same way: the changing parts after the conversation', async () => {
    const turns = [{role: 'user', content: 'Steve: hi'}];
    const {model, packs} = claude();
    const calls = [];
    const other = {sendRequest: (...args) => { calls.push(args); return Promise.resolve('ok'); }};

    await prompter(other).promptConvo(turns);
    const [messages, system] = calls[0];
    assert.equal(calls[0].length, 2, 'every model is called as before, with the messages and the system prompt');
    assert.ok(!system.includes('MEMORY TEXT') && !system.includes('EXAMPLE TEXT'));
    assert.deepEqual(messages.slice(0, 1), turns);
    assert.equal(messages.at(-1).content, 'EXAMPLES (made up to show how to respond; not part of this conversation):\nEXAMPLE TEXT\n\nMEMORY (a summary of older conversation; the conversation above is newer):\nMEMORY TEXT');

    await prompter(model).promptConvo(turns);
    assert.equal(textOf(packs[0].system), system, 'Claude gets the same system prompt');
    assert.equal(packs[0].messages[0].content.at(-1).text, messages.at(-1).content, 'and the same fresh block, past its marker');
    assert.equal(markers(packs[0]), 2);
});

test('on the tool path, Claude gets the memory summary with the fresh state, not in the system prompt', async () => {
    setSettings({base_profile: 'assistant', num_examples: 0, blocked_actions: []});
    const agent = {name: 'TestBot', history: {memory: 'MEMORY TEXT'}, blocked_actions: [], self_prompter: {isStopped: () => true}};
    const p = new Prompter(agent, {name: 'TestBot', model: 'ollama/test', cooldown: 0});
    p._saveLog = () => Promise.resolve();
    const packs = [];
    p.chat_model = {model_name: 'claude-test', anthropic: {messages: {create: pack => {
        packs.push(structuredClone(pack));
        return Promise.resolve({stop_reason: 'end_turn', content: [{type: 'text', text: 'ok'}]});
    }}}};
    await p.promptTools([{role: 'user', content: 'Steve: hi'}], []);
    const system = textOf(packs[0].system);
    assert.ok(!system.includes('MEMORY TEXT'), 'the summary is not in the system prompt');
    assert.match(system, /native function interface/, 'the fixed examples line stays in it');
    const last = packs[0].messages.at(-1);
    assert.equal(last.role, 'user');
    assert.match(textOf(last.content), /MEMORY \(a summary of older conversation[^\n]*\nMEMORY TEXT/);
    assert.ok(!JSON.stringify(last).includes('cache_control'), 'the fresh part is not marked');
});

test('a whitespace-only turn or system prompt never produces a blank text block when fresh state is appended', async () => {
    const {model, packs} = claude();
    await model.sendRequest([{role: 'user', content: '   '}, fresh('STATE')], '   ');
    assert.equal(packs[0].system, '   ');
    assert.deepEqual(packs[0].messages[0].content, [{type: 'text', text: `${FRESH_HEADING}\nSTATE`}]);
});

test('an opening request with no prior history sends only the fresh block without a filler turn or wasted turn marker', async () => {
    const {model, packs} = claude();
    await model.sendRequest([fresh('STATE 1')], 'SYSTEM');
    assert.deepEqual(packs[0].system, [{type: 'text', text: 'SYSTEM', cache_control: five}]);
    assert.deepEqual(packs[0].messages, [{role: 'user', content: `${FRESH_HEADING}\nSTATE 1`}]);
    assert.equal(markers(packs[0]), 1);

    await prompter(model).promptConvo([]);
    assert.equal(packs[1].messages.length, 1);
    assert.equal(packs[1].messages[0].role, 'user');
    assert.equal(typeof packs[1].messages[0].content, 'string');
    assert.ok(!packs[1].messages[0].content.startsWith('_'));
    assert.equal(markers(packs[1]), 1);
});
