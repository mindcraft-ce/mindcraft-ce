import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Prompter } from '../src/models/prompter.js';
import { setSettings } from '../src/agent/settings.js';
import { getCommand } from '../src/agent/commands/index.js';
import { clearPerceptionCache } from '../src/agent/topography/service.js';

// The stats, the inventory and the map block change on every turn. They are sent after the conversation, as
// its latest message, so the system prompt stays the same from turn to turn and a provider can reuse the
// unchanged start of a request from its cache. Every prompt mode still gets the blocks its template names,
// and only those.

const root = process.cwd();
const temporary = mkdtempSync(path.join(tmpdir(), 'mindcraft-per-turn-state-'));
const realFetch = globalThis.fetch;

// What the bot reads this turn. The commands that report it are stubbed to print these values.
const world = { health: 20, items: 'oak_log: 1' };
const stubs = {
    '!stats': () => `STATS health ${world.health}`,
    '!entities': () => 'ENTITIES none',
    '!nearbyBlocks': () => 'BLOCKS grass_block',
    '!inventory': () => `INVENTORY ${world.items}`,
};
const performs = {};

test.before(() => {
    process.chdir(temporary);
    for (const [name, stub] of Object.entries(stubs)) {
        performs[name] = getCommand(name).perform;
        getCommand(name).perform = async () => stub();
    }
    // A map service that centres its block wherever the bot asks from.
    globalThis.fetch = (url) => {
        const query = new URL(String(url)).searchParams;
        const body = String(url).includes('/settlements') ? { settlements: [] }
            : { center: { x: Number(query.get('x')), z: Number(query.get('z')) }, size_chunks: 16, lod: [], biome: 'minecraft:plains' };
        return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
    };
});
test.after(() => {
    for (const [name, perform] of Object.entries(performs)) getCommand(name).perform = perform;
    globalThis.fetch = realFetch;
    process.chdir(root);
    rmSync(temporary, { recursive: true, force: true });
});

function make(profile = {}) {
    setSettings({ base_profile: 'assistant', num_examples: 0, blocked_actions: [] });
    const agent = {
        name: 'TestBot', history: { memory: 'old-memory' }, blocked_actions: [], task: { task_id: null },
        self_prompter: { isStopped: () => true }, actions: { currentActionLabel: '' },
        bot: { entity: { position: { x: 0, y: 64, z: 0 } }, game: { dimension: 'overworld' }, inventory: {} },
    };
    const prompter = new Prompter(agent, { name: 'TestBot', model: 'ollama/test', cooldown: 0,
        cartography_enabled: true, ...profile });
    agent.prompter = prompter;
    prompter.convo_examples = prompter.coding_examples = { createExampleMessage: async () => 'Examples: none' };
    prompter.skill_libary = { getRelevantSkillDocs: async () => 'skill docs' };
    // One fake model for every path: it records the system prompt and the messages it was sent.
    const sent = [];
    const model = {
        model_name: 'fake',
        sendRequest: async (messages, system) => { sent.push({ messages, system }); return '```//ok```'; },
        sendToolRequest: async (messages, system) => { sent.push({ messages, system }); return ['ok', []]; },
    };
    prompter.chat_model = prompter.code_model = prompter.brain_model = prompter.task_model = prompter.rp_model = model;
    return { prompter, agent, sent };
}

// Sends the same conversation twice, with the stats, the inventory and the bot's position changed in between,
// and returns what the model was sent each time.
async function twoTurns(agent, sent, send) {
    world.health = 20;
    world.items = 'oak_log: 1';
    agent.bot.entity.position.x = 0;
    clearPerceptionCache();
    await send();
    world.health = 5;
    world.items = 'diamond: 3';
    agent.bot.entity.position.x = 160;
    clearPerceptionCache();
    await send();
    assert.equal(sent.length, 2);
    return sent;
}

const conversation = [{ role: 'user', content: 'Player: hi' }, { role: 'assistant', content: 'Hello!' },
    { role: 'user', content: 'Player: come here' }];
const MAP_BLOCK = /TOPOGRAPHY 16x16 chunks/;

function assertStateAfterConversation(first, second, { map = true } = {}) {
    assert.equal(second.system, first.system, 'the system prompt is the same on both turns');
    for (const request of [first, second]) {
        assert.doesNotMatch(request.system, /STATS health|INVENTORY|BLOCKS grass_block/);
        assert.doesNotMatch(request.system, MAP_BLOCK);
        assert.doesNotMatch(request.system, /\$(STATS|INVENTORY|TOPOGRAPHY)/);
    }
    assert.deepEqual(second.messages.slice(0, conversation.length), conversation, 'the conversation comes first, unchanged');
    assert.equal(second.messages.length, conversation.length + 1);
    const state = second.messages.at(-1);
    assert.equal(state.role, 'user');
    // The live state is the last section of the fresh block, under the heading that says it is current.
    assert.match(state.content, /(^|\n\n)CURRENT STATE \(fresh[^\n]*\nSTATS health 5/);
    assert.match(state.content, /BLOCKS grass_block/);
    assert.match(state.content, /INVENTORY diamond: 3/);
    if (map) assert.match(state.content, /TOPOGRAPHY 16x16 chunks centered at \(160,0\)/);
    else assert.doesNotMatch(state.content, MAP_BLOCK);
    assert.match(first.messages.at(-1).content, /STATS health 20/);
}

test('legacy !command conversing: the state follows the conversation', async () => {
    const { prompter, agent, sent } = make({ use_function_calling: false });
    const [first, second] = await twoTurns(agent, sent, () => prompter.promptConvo(conversation));
    assertStateAfterConversation(first, second);
    assert.match(second.system, /North is -Z/, 'the map guide stays in the system prompt');
});

test('legacy !command coding: the state follows the conversation', async () => {
    const { prompter, agent, sent } = make({ use_function_calling: false });
    const [first, second] = await twoTurns(agent, sent, () => prompter.promptCoding(conversation));
    assertStateAfterConversation(first, second);
});

test('native tools conversing: the state follows the conversation', async () => {
    const { prompter, agent, sent } = make({ use_function_calling: true });
    const [first, second] = await twoTurns(agent, sent, () => prompter.promptTools(conversation, []));
    assertStateAfterConversation(first, second);
});

test('native tools coding: the state follows the conversation', async () => {
    const { prompter, agent, sent } = make({ use_function_calling: true });
    const [first, second] = await twoTurns(agent, sent, () => prompter.promptCoding(conversation));
    assertStateAfterConversation(first, second);
});

test('brain and task agents: the state follows the conversation', async () => {
    const { prompter, agent, sent } = make({ use_function_calling: true, use_brain_agent: true });
    const [first, second] = await twoTurns(agent, sent, () => prompter.handleRequest('brain', conversation, []));
    assertStateAfterConversation(first, second);

    sent.length = 0;
    // The task agent's system prompt is its template, filled in once, ahead of its objective.
    const task = async () => {
        const { system, fresh } = await prompter.layoutRequest(prompter.profile.task_agent, []);
        await prompter.requestTools(conversation, `${system}\nObjective: come here`, [], null, prompter.task_model, 'task', { fresh });
    };
    const [taskFirst, taskSecond] = await twoTurns(agent, sent, task);
    assertStateAfterConversation(taskFirst, taskSecond);
});

test('the RP voice gets the stats and inventory after the conversation, without the map', async () => {
    const { prompter, agent, sent } = make({ use_function_calling: true, use_brain_agent: true });
    const [first, second] = await twoTurns(agent, sent, () => prompter.handleRequest('rp', conversation, []));
    assertStateAfterConversation(first, second, { map: false });
});

test('a profile template that still names the per-turn blocks sends them once, after the conversation', async () => {
    const conversing = 'You are $NAME.\n$STATS\n$TOPOGRAPHY\n$INVENTORY\nConversation Begin:';
    const { prompter, agent, sent } = make({ use_function_calling: false, conversing });
    const [first, second] = await twoTurns(agent, sent, () => prompter.promptConvo(conversation));
    assertStateAfterConversation(first, second);
    assert.match(second.system, /^You are TestBot\./);
});

test('a profile that leaves out the per-turn blocks is sent none of them', async () => {
    const conversing = 'You are $NAME.\nConversation Begin:';
    const { prompter, agent, sent } = make({ use_function_calling: false, conversing });
    await twoTurns(agent, sent, () => prompter.promptConvo(conversation));
    for (const request of sent) {
        assert.deepEqual(request.messages, conversation, 'no state message is added');
        assert.equal(request.system, 'You are TestBot.\nConversation Begin:');
    }
});

test('a profile that names only some of the blocks is sent only those', async () => {
    const coding = 'You are $NAME.\n$STATS\nConversation:';
    const { prompter, agent, sent } = make({ use_function_calling: false, coding });
    const [, second] = await twoTurns(agent, sent, () => prompter.promptCoding(conversation));
    const state = second.messages.at(-1).content;
    assert.match(state, /STATS health 5/);
    assert.doesNotMatch(state, /INVENTORY/);
    assert.doesNotMatch(state, MAP_BLOCK);
});

test('the native tool path still sends the stats and inventory a template leaves out, as on develop', async () => {
    const { prompter, agent, sent } = make({ use_function_calling: true, conversing: 'You are $NAME.' });
    const [, second] = await twoTurns(agent, sent, () => prompter.promptTools(conversation, []));
    const state = second.messages.at(-1).content;
    assert.match(state, /STATS health 5/);
    assert.match(state, /INVENTORY diamond: 3/);
    assert.doesNotMatch(state, MAP_BLOCK, 'the map only comes when the template names it');
});

test('the code agents\' requests get the stats and inventory, but no map, as on develop', async () => {
    const { prompter, agent, sent } = make({ use_function_calling: true });
    const [first, second] = await twoTurns(agent, sent,
        () => prompter.requestTools(conversation, 'Write code.', [], null, prompter.code_model));
    assertStateAfterConversation(first, second, { map: false });
});

test('without a bot in the world, its state is not read, and the memory summary still follows the conversation', async () => {
    const { prompter, agent, sent } = make({ use_function_calling: false });
    agent.bot = { entity: null };
    await prompter.promptConvo(conversation);
    assert.deepEqual(sent[0].messages.slice(0, conversation.length), conversation);
    const fresh = sent[0].messages.at(-1).content;
    assert.doesNotMatch(fresh, /CURRENT STATE|STATS|INVENTORY|TOPOGRAPHY/);
    assert.match(fresh, /MEMORY \(a summary of older conversation[^\n]*\nold-memory/);
});

test('the memory summary and the examples follow the conversation too, for every model', async () => {
    const { prompter, agent, sent } = make({ use_function_calling: false });
    const [first, second] = await twoTurns(agent, sent, () => prompter.promptConvo(conversation));
    assert.equal(second.system, first.system);
    assert.doesNotMatch(second.system, /old-memory|Examples: none/);
    // Each under its own heading, before the live state: the summary is older than the conversation, and the
    // examples are made up, so neither is called current, and the block ends on the state, not on an example.
    const fresh = second.messages.at(-1).content;
    assert.match(fresh, /^EXAMPLES \(made up[^\n]*\nExamples: none\n\nMEMORY \(a summary of older conversation[^\n]*\nold-memory\n\nCURRENT STATE \(fresh/);
});
