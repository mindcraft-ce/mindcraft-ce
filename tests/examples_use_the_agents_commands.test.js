// The example chats in a text prompt show a model how to call commands, so they are only of commands the agent has.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setSettings } from '../src/agent/settings.js';
import { commandExists, containsCommand } from '../src/agent/commands/index.js';
import { runTogether } from '../src/agent/framework/index.js';
import { selfPrompting } from '../src/agent/self_prompting/index.js';
import { vision } from '../src/agent/vision/index.js';
import { Prompter } from '../src/models/prompter.js';
import { withVision } from './helpers/vision.js';

// A prompter writes its agent's files under the current folder.
const root = process.cwd();
const temporary = mkdtempSync(path.join(tmpdir(), 'mindcraft-examples-'));
test.before(() => process.chdir(temporary));
test.after(() => { process.chdir(root); rmSync(temporary, { recursive: true, force: true }); });

const examples = [
    [
        { role: 'user', content: 'd7297: look here' },
        { role: 'assistant', content: 'Okay! !lookAtPlayer("d7297", "at")' },
    ],
    [
        { role: 'user', content: 'bobby: here, take a look at your things' },
        { role: 'assistant', content: 'Sure. !inventory' },
    ],
    [
        { role: 'user', content: 'greg: hello' },
        { role: 'assistant', content: 'Hello greg!' },
    ],
];

/** An agent's prompter as it is once the agent has started, and what was warned of since. */
async function prompterFor(t, settings, agentOver = {}, profile = {}) {
    t.mock.method(console, 'log', () => {});
    const warn = t.mock.method(console, 'warn', () => {});
    t.after(() => setSettings({}));
    setSettings({ base_profile: 'assistant', num_examples: 2, fair_play: 'off', ...settings });
    const agent = { name: 'TestBot', history: { memory: '' }, blocked_actions: [], ...agentOver };
    const prompter = new Prompter(agent, { name: 'TestBot', model: 'ollama/test', embedding: 'none', conversation_examples: examples, ...profile });
    agent.prompter = prompter;
    prompter.skill_libary = { initSkillLibrary: () => Promise.resolve() };
    await prompter.initExamples();
    withVision(agent); // the modules are set up after the prompter, as when an agent starts
    return { prompter, warned: () => warn.mock.calls.map(call => call.arguments.join(' ')) };
}

/** The examples an agent's prompt is given after a player says "look here". */
async function shownFor(...given) {
    const { prompter } = await prompterFor(...given);
    return await prompter.replaceStrings('$EXAMPLES', [{ role: 'user', content: 'Steve: look here' }], prompter.convo_examples);
}

test('an agent with vision is shown how to look', async t => {
    const shown = await shownFor(t, { allow_vision: true });
    assert.match(shown, /!lookAtPlayer/);
    assert.match(shown, /!inventory/);
});

test('an agent without vision is not, and gets another example in its place', async t => {
    const shown = await shownFor(t, { allow_vision: false });
    assert.doesNotMatch(shown, /!lookAt/);
    assert.match(shown, /!inventory/);
    assert.match(shown, /Hello greg!/, 'an example with no command is for everyone');
});

test('nor is an agent under fair play, or one whose command is blocked', async t => {
    assert.doesNotMatch(await shownFor(t, { allow_vision: true, fair_play: 'strict' }), /!lookAt/);
    assert.doesNotMatch(await shownFor(t, { allow_vision: true }, { blocked_actions: ['!lookAtPlayer'] }), /!lookAt/);
});

const building = [
    [
        { role: 'user', content: 'poppy: build a house here' },
        { role: 'assistant', content: 'Sure. !newAction("Build a house.")' },
    ],
    ...examples,
];

test('an example of generated code is for an agent that may run it', async t => {
    const asked = { conversation_examples: building };
    assert.doesNotMatch(await shownFor(t, { allow_vision: true, allow_insecure_coding: false, num_examples: 4 }, {}, asked), /!newAction/);
    assert.match(await shownFor(t, { allow_vision: true, allow_insecure_coding: true, num_examples: 4 }, {}, asked), /!newAction/);
});

test('every command the default examples call is one an agent can have', t => {
    t.after(() => setSettings({}));
    setSettings({ allow_vision: true, fair_play: 'off' });
    const agent = { prompter: { profile: {} }, blocked_actions: [] };
    runTogether([selfPrompting, vision], agent);
    const { conversation_examples } = JSON.parse(readFileSync(new URL('../profiles/defaults/_default.json', import.meta.url), 'utf8'));
    const called = conversation_examples.flat().filter(turn => turn.role === 'assistant').map(turn => containsCommand(turn.content)).filter(Boolean);
    assert.ok(called.includes('!lookAtPlayer') && called.includes('!goal'));
    assert.deepEqual(called.filter(command => !commandExists(command, agent)), []);
});

test('the examples left out are reported once, each with the command it is left out for', async t => {
    t.after(() => setSettings({}));
    const misspelled = [{ role: 'user', content: 'greg: get me some wood' }, { role: 'assistant', content: '!collectBlock("oak_log", 10)' }];
    const { prompter, warned } = await prompterFor(t, { allow_vision: false }, {}, { conversation_examples: [misspelled, ...examples] });
    const ask = () => prompter.replaceStrings('$EXAMPLES', [{ role: 'user', content: 'Steve: hello' }], prompter.convo_examples);
    await ask();
    await ask();
    const reports = warned().filter(text => text.includes('left out'));
    assert.equal(reports.length, 1);
    assert.match(reports[0], /!collectBlock: "greg: get me some wood"/);
    assert.match(reports[0], /!lookAtPlayer: "d7297: look here"/);
    assert.doesNotMatch(reports[0], /inventory|hello/);
});

test('with none left out nothing is reported', async t => {
    const { prompter, warned } = await prompterFor(t, { allow_vision: true });
    await prompter.replaceStrings('$EXAMPLES', [{ role: 'user', content: 'Steve: hello' }], prompter.convo_examples);
    assert.deepEqual(warned().filter(text => text.includes('left out')), []);
});
