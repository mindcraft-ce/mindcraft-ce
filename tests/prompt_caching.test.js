import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { markForCache, cacheMarker } from '../src/models/prompt_cache.js';
import { sendToolRequest, toolCallMessage } from '../src/models/_tool_request.js';
import { Prompter } from '../src/models/prompter.js';
import { FRESH_HEADING } from '../src/models/prompt_layout.js';
import { setSettings } from '../src/agent/settings.js';

// Claude's native tool requests carry cache markers at the end of the tools, the system prompt and the
// conversation so far, never on the fresh state sent once at the end.

const root = process.cwd();
const temporary = mkdtempSync(path.join(tmpdir(), 'mindcraft-prompt-cache-'));
test.before(() => process.chdir(temporary));
test.after(() => { process.chdir(root); rmSync(temporary, {recursive: true, force: true}); });
test.beforeEach(() => setSettings({}));

const tools = ['stats', 'inventory', 'collectBlocks'].map(name => ({type: 'function', function: {
    name, description: `The ${name} tool`, parameters: {type: 'object', properties: {}},
}}));
const five = {type: 'ephemeral'};
function claude(replies) {
    const packs = [];
    const provider = {model_name: 'claude-test', anthropic: {messages: {create: pack => {
        packs.push(structuredClone(pack));
        return Promise.resolve(replies[Math.min(packs.length, replies.length) - 1]);
    }}}};
    return {provider, packs};
}
const markers = pack => JSON.stringify(pack).match(/cache_control/g)?.length || 0;
// A request as the cache sees it: markers aside, and string content as the one text block it stands for.
// (The API renders the two forms the same.)
function unmarked(value) {
    if (Array.isArray(value)) return value.map(unmarked);
    if (value && typeof value.content === 'string' && value.role)
        return unmarked({...value, content: [{type: 'text', text: value.content}]});
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'cache_control').map(([k, v]) => [k, unmarked(v)]));
}

test('markers go on the last tool, the system prompt and the last repeated message, not the fresh block', () => {
    const fresh = `${FRESH_HEADING}\nhp 20`;
    const body = markForCache({
        tools: [{name: 'a'}, {name: 'b'}],
        system: 'SYSTEM',
        messages: [{role: 'user', content: 'Steve: hi'}, {role: 'user', content: fresh}],
    });
    assert.equal(body.tools[0].cache_control, undefined);
    assert.deepEqual(body.tools[1].cache_control, five);
    assert.deepEqual(body.system, [{type: 'text', text: 'SYSTEM', cache_control: five}]);
    assert.deepEqual(body.messages[0].content, [{type: 'text', text: 'Steve: hi', cache_control: five}]);
    assert.equal(body.messages[1].content, fresh);
    assert.equal(markers(body), 3);
    // A closing turn, sent once, is left out too.
    const closed = markForCache({messages: [{role: 'user', content: 'Steve: hi'}, {role: 'user', content: '_'}]}, {uncachedTail: 1});
    assert.equal(closed.messages[1].content, '_');
    assert.equal(markers(closed), 1);
});

test('a thinking block or an empty text block never carries a marker', () => {
    const thinking = {type: 'thinking', thinking: 'plan', signature: 'signed'};
    const body = markForCache({messages: [
        {role: 'user', content: 'hi'},
        {role: 'assistant', content: [{type: 'tool_use', id: 't1', name: 'stats', input: {}}, thinking, {type: 'text', text: ''}]},
    ]});
    assert.deepEqual(body.messages[1].content[0].cache_control, five);
    assert.deepEqual(body.messages[1].content[1], thinking);
    assert.equal(body.messages[1].content[2].cache_control, undefined);
    const onlyThinking = markForCache({messages: [{role: 'user', content: 'hi'}, {role: 'assistant', content: [thinking]}]});
    assert.deepEqual(onlyThinking.messages[0].content[0].cache_control, five);
    assert.deepEqual(onlyThinking.messages[1].content, [thinking]);
});

test('the setting picks the lifetime, and off leaves the request as it was', () => {
    const request = () => ({tools: [{name: 'a'}], system: 'SYSTEM', messages: [{role: 'user', content: 'hi'}]});
    assert.deepEqual(markForCache(request(), {setting: 'off'}), request());
    assert.deepEqual(markForCache(request(), {setting: '1h'}).tools[0].cache_control, {type: 'ephemeral', ttl: '1h'});
    setSettings({prompt_caching: 'off'});
    assert.equal(cacheMarker(), null);
    setSettings({prompt_caching: '1h'});
    assert.equal(cacheMarker().ttl, '1h');
    setSettings({});
    assert.deepEqual(cacheMarker(), five);
    // A value it doesn't know caches as "5m", with a warning: throwing would silence the bot.
    const warn = console.warn, warnings = [];
    console.warn = message => warnings.push(message);
    try {
        assert.deepEqual(cacheMarker('10m'), five);
        assert.deepEqual(cacheMarker('30m'), five);
    } finally { console.warn = warn; }
    assert.equal(warnings.length, 1, 'warned once');
    assert.match(warnings[0], /prompt_caching/);
});

test('a blank text block never carries a marker', () => {
    const body = markForCache({messages: [{role: 'user', content: 'Steve: hi'}, {role: 'assistant', content: 'ok'},
        {role: 'user', content: '\n'}]});
    assert.equal(body.messages[2].content, '\n', 'the blank turn is left as it was');
    assert.ok(body.messages[1].content[0].cache_control, 'the marker goes on the turn before it');
});

test('each step of a tool loop repeats the last one up to its marker, and marks only what is new', async () => {
    const call = {content: [{type: 'tool_use', id: 'tool-1', name: 'stats', input: {}}], stop_reason: 'tool_use'};
    const {provider, packs} = claude([call, {content: [{type: 'text', text: 'Done'}], stop_reason: 'end_turn'}]);
    const state = n => ({role: 'user', content: `${FRESH_HEADING}\nstep ${n}`});
    const history = [{role: 'user', content: 'Steve: how are you?'}];
    const [text, calls] = await sendToolRequest(provider, [...history, state(1)], 'SYSTEM', tools);
    history.push(toolCallMessage(text, calls), {role: 'tool', name: 'stats', tool_call_id: calls[0].id, content: 'Health 20'});
    await sendToolRequest(provider, [...history, state(2)], 'SYSTEM', tools);

    // The first request has no turn of the bot's yet: the tools, the system prompt and its last turn. The second
    // also marks where the first put its last marker.
    assert.equal(markers(packs[0]), 3);
    assert.equal(markers(packs[1]), 4);
    for (const pack of packs)
        assert.equal(typeof pack.messages.at(-1).content, 'string', 'the fresh state carries no marker');
    // The first request's marked start reappears byte for byte at the start of the second.
    const first = unmarked(packs[0]), second = unmarked(packs[1]);
    assert.deepEqual(second.tools, first.tools);
    assert.deepEqual(second.system, first.system);
    assert.deepEqual(second.messages[0], first.messages[0]);
    assert.ok(packs[1].messages[2].content[0].cache_control, 'the newest tool result is marked');
    assert.deepEqual(packs[1].messages[0].content, packs[0].messages[0].content,
        'and so is the turn the first request marked, so a big step still finds its entry');
});

test('a step with many parallel tool calls still marks where the step before it ended', () => {
    // Twelve calls and their twelve results: more than Claude looks back from the newest marker.
    const uses = Array.from({length: 12}, (_, i) => ({type: 'tool_use', id: `t${i}`, name: 'stats', input: {}}));
    const results = uses.map(use => ({type: 'tool_result', tool_use_id: use.id, content: 'ok'}));
    const body = markForCache({system: 'SYSTEM', messages: [{role: 'user', content: 'Steve: build a wall'},
        {role: 'assistant', content: uses}, {role: 'user', content: results}, {role: 'user', content: `${FRESH_HEADING}\nstate`}]});
    assert.ok(body.messages[2].content.at(-1).cache_control, 'the newest result');
    assert.ok(body.messages[0].content[0].cache_control, 'the turn the step before marked');
    assert.equal(markers(body), 3, 'no tools here: the system prompt and the two');
});

test('prompt caching off sends the request it sent before', async () => {
    setSettings({prompt_caching: 'off'});
    const {provider, packs} = claude([{content: [{type: 'text', text: 'ok'}], stop_reason: 'end_turn'}]);
    await sendToolRequest(provider, [{role: 'user', content: 'hi'}], 'SYSTEM', tools);
    assert.equal(markers(packs[0]), 0);
    assert.equal(packs[0].system, 'SYSTEM');
});

test('the prompter leaves the fresh state it adds out of the cache', async () => {
    setSettings({base_profile: 'assistant', num_examples: 0});
    const agent = {name: 'TestBot', history: {memory: ''}, blocked_actions: [], task: {},
        bot: {entity: {position: {x: 0, y: 64, z: 0}}, inventory: {}}};
    const prompter = new Prompter(agent, {name: 'TestBot', model: 'ollama/test', cooldown: 0});
    // Each per-turn block is filled in by itself (prompter.withFresh).
    prompter.replaceStrings = prompt => Promise.resolve({'$STATS': 'hp 20', '$INVENTORY': 'nothing'}[prompt] ?? prompt);
    const {provider, packs} = claude([{content: [{type: 'text', text: 'ok'}], stop_reason: 'end_turn'}]);
    await prompter.requestTools([{role: 'user', content: 'Steve: hi'}], 'SYSTEM', tools, null, provider);
    assert.equal(packs[0].messages.at(-1).content, 'CURRENT STATE (fresh, takes precedence over older observations):\nhp 20\nnothing');
    assert.deepEqual(packs[0].messages.at(-2).content, [{type: 'text', text: 'Steve: hi', cache_control: five}]);
});

test('a role prompt that names the stats sends them once, with the parts caching moves', async () => {
    setSettings({base_profile: 'assistant', num_examples: 0});
    const agent = {name: 'TestBot', history: {memory: ''}, blocked_actions: [], task: {},
        bot: {entity: {position: {x: 0, y: 64, z: 0}}, inventory: {}}};
    const prompter = new Prompter(agent, {name: 'TestBot', model: 'ollama/test', cooldown: 0,
        rp_agent: 'You are TestBot. $STATS Remember: $MEMORY'});
    prompter.replaceStrings = prompt => Promise.resolve(
        {'$STATS': 'hp 20', '$INVENTORY': 'nothing'}[prompt] ?? prompt.replaceAll('$MEMORY', 'met Steve'));
    const {provider, packs} = claude([{content: [{type: 'text', text: 'ok'}], stop_reason: 'end_turn'}]);
    prompter.rp_model = provider;
    await prompter.handleRequest('rp', [{role: 'user', content: 'Steve: hi'}], tools);
    const system = JSON.stringify(packs[0].system);
    assert.ok(!system.includes('hp 20') && !system.includes('met Steve'), 'nothing that changes stays in the system prompt');
    assert.equal(packs[0].messages.at(-1).content,
        'MEMORY (a summary of older conversation; the conversation above is newer):\nmet Steve\n\nCURRENT STATE (fresh, takes precedence over older observations):\nhp 20\nnothing');
});
