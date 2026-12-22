// The result the model reads: what modules add to a result in passing is added where the result is handed to
// the model, and nowhere else (src/agent/turn/points.js, src/agent/turn/result.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ActionManager } from '../../src/agent/action_manager.js';
import { RESULT } from '../../src/agent/turn/points.js';
import { readByModel, withLines } from '../../src/agent/turn/result.js';
import { attach } from '../helpers/attach.js';
import { TaskAgent } from '../../src/agent/agents/task.js';
import { sendToolRequest } from '../../src/models/_tool_request.js';
import { setSettings } from '../../src/agent/settings.js';

/** Adds `word` to the end of the words. */
const adding = word => (next, text) => `${next(text)} ${word}`;

function agentWithRunner() {
    const bot = Object.assign(new EventEmitter(), { output: '', interrupt_code: false });
    const agent = { bot, clearBotLogs: () => { bot.output = ''; bot.interrupt_code = false; }, requestInterrupt: () => {} };
    agent.actions = new ActionManager(agent);
    return agent;
}
/** A module with something to tell the model once: `note(words)` leaves it for the next result that is read. */
function tellingOnce(agent) {
    const waiting = [];
    attach(agent, ctx => ctx.intercept(RESULT, 'notes', (next, text) => withLines(next(text), waiting.splice(0))));
    return words => waiting.push(words);
}

test('with no module standing in it, a result is read as it is', () => {
    const agent = { bot: new EventEmitter() };
    assert.equal(readByModel(agent, 'Collected 3 oak_log.'), 'Collected 3 oak_log.');
    const result = { status: 'ok', text: 'done', message: 'done' };
    assert.equal(readByModel(agent, result), result);
});

test('what modules add is added from the inside out: the hint, then the notes', () => {
    const agent = { bot: new EventEmitter() };
    // Attached notes first: the bands say where each stands, not the order they came in.
    attach(agent, ctx => ctx.intercept(RESULT, 'notes', adding('+notes')));
    attach(agent, ctx => ctx.intercept(RESULT, 'hint', adding('+hint')));
    assert.equal(readByModel(agent, 'done'), 'done +hint +notes');
});

test('a tool\'s result keeps its shape, with its words added to', () => {
    const agent = { bot: new EventEmitter() };
    attach(agent, ctx => ctx.intercept(RESULT, 'notes', adding('+notes')));
    const result = { status: 'failed', code: 'not_found', text: 'No sand.', message: 'No sand.', success: false };
    assert.deepEqual(readByModel(agent, result), { ...result, text: 'No sand. +notes', message: 'No sand. +notes' });
    assert.equal(result.text, 'No sand.', 'the result given is not changed');
    // A message that says something else than the text is the caller's own, and is left as it is.
    assert.deepEqual(readByModel(agent, { text: 'No sand.', message: 'Action output:\nNo sand.' }),
        { text: 'No sand. +notes', message: 'Action output:\nNo sand.' });
    for (const other of [null, undefined, 3, { status: 'ok' }, ['a']])
        assert.equal(readByModel(agent, other), other, 'anything without words comes back as it is');
});

test('a note told once is not used up by an action whose result nobody reads', async () => {
    const agent = agentWithRunner();
    const note = tellingOnce(agent);
    note('The chest at 3, 64, 0 is gone.');
    // A mode acts between the model's commands, and its result is thrown away.
    const unread = await agent.actions.runAction('mode:torch_placing', () => { agent.bot.output += 'Placed a torch.'; return Promise.resolve(); });
    assert.doesNotMatch(unread.message, /chest/, 'an action\'s result is its own words');

    const command = await agent.actions.runAction('action:collectBlocks', () => { agent.bot.output += 'Collected 3 oak_log.'; return Promise.resolve(); });
    assert.match(readByModel(agent, command.message), /Collected 3 oak_log\.\nThe chest at 3, 64, 0 is gone\.$/);
    assert.equal(readByModel(agent, 'Collected 1 sand.'), 'Collected 1 sand.', 'told once');
});

test('lines go under a result\'s words, and a result with no words becomes the lines: a note is never dropped with it', () => {
    assert.equal(withLines('Collected 3 oak_log.', ['The chest is gone.']), 'Collected 3 oak_log.\nThe chest is gone.');
    assert.equal(withLines('', ['The chest is gone.', 'So is the furnace.']), 'The chest is gone.\nSo is the furnace.');
    assert.equal(withLines('Done.', []), 'Done.');
    assert.equal(withLines('', []), '');
});

test('a building inspection is read as it is, and what a module has to tell waits for the next result', async () => {
    // The inspection's words are a grid that is parsed again: here to keep a summary of it, and at every later
    // request to shorten the older ones. A line added under it would leave it whole in the model's context for good.
    setSettings({ building_tools: true, agent_max_steps: 5, agent_max_tool_calls: 10, max_tool_calls_per_response: 10 });
    const bot = { blockAt: ({ y }) => ({ name: y === 0 ? 'oak_planks' : 'air', getProperties: () => ({}) }) };
    const calls = [
        { id: 'grid', name: 'inspectBuilding', arguments: { minX: 0, minY: 0, minZ: 0, maxX: 3, maxY: 3, maxZ: 3 } },
        { id: 'one', name: 'inspectBlock', arguments: { x: 0, y: 0, z: 0 } },
    ];
    const requests = [], persisted = [];
    const provider = { constructor: { prefix: 'qwen' }, model_name: 'test', openai: { chat: { completions: { create: pack => {
        requests.push(pack.messages);
        const call = calls[requests.length - 1];
        return Promise.resolve({ choices: [{ message: call
            ? { content: '', tool_calls: [{ id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] }
            : { content: 'done' } }] });
    } } } } };
    const agent = { name: 'Andy', bot, prompter: { profile: {}, chat_model: provider, promptTools: (h, defs) => sendToolRequest(provider, h, '', defs, null, { buildingTools: true }) },
        history: { add: (_name, text) => { persisted.push(text); return Promise.resolve(); }, save: () => Promise.resolve() }, routeResponse: () => Promise.resolve() };
    const note = tellingOnce(agent);
    note('The chest at 3, 64, 0 is gone.');
    const task = new TaskAgent(agent);
    await task.runLoop([{ role: 'user', content: 'inspect' }], null, true, () => false, 4);

    const read = id => requests.at(-1).find(message => message.tool_call_id === id).content;
    assert.ok(JSON.parse(read('grid')).layers, 'the grid the model reads is the grid alone');
    assert.match(persisted.find(text => text.startsWith('inspectBuilding: ')), /^inspectBuilding: \{"historical_snapshot"/, 'and what is kept of it is its summary');
    assert.doesNotMatch(task.lastResults[0].text, /"layers"/);
    assert.match(read('one'), /\nThe chest at 3, 64, 0 is gone\.$/, 'the note is told with the next result');
    assert.equal(persisted.filter(text => text.includes('The chest at 3, 64, 0 is gone.')).length, 1, 'once');
});
