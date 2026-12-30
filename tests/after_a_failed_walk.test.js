// Several calls in one reply: what a walk was for is not done where the walk ended instead, and everything else goes on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskAgent } from '../src/agent/agents/task.js';
import { setSettings } from '../src/agent/settings.js';
import { toolResult } from '../src/agent/tool_result.js';
import { loadGameData } from './helpers/digging_bot.js';

loadGameData(); // for the names of items and blocks in the calls

const HOLD = /^\[blocked: not_there\] This call was NOT executed: goTo\w+ did not get there/;
const call = (name, args = {}) => ({ id: `${name}-call`, name, arguments: args });
const walk = call('goToPlayer', { player_name: 'Steve', closeness: 3 });

/** Runs the loop of a model that answers with these calls at once, then ends. `ends`: how an action by a name ends, if not well. */
async function reply(calls, ends = {}, conversation = true) {
    setSettings({ agent_max_steps: 5, agent_max_tool_calls: 20, max_tool_calls_per_response: 10, tool_narration: 'none' });
    const ran = [], asked = [];
    const answer = history => {
        asked.push(structuredClone(history));
        if (asked.length === 1) return Promise.resolve(['', calls]);
        return Promise.resolve(conversation ? ['I am stuck here.', []] : ['', [call('taskDone', { summary: 'done' })]]);
    };
    const agent = {
        name: 'TestBot', bot: { modes: { getMiniDocs: () => 'modes' } },
        actions: { runAction: label => {
            const name = label.replace('action:', '');
            ran.push(name);
            const status = ends[name] ?? 'ok';
            return Promise.resolve({ ...toolResult(status, status === 'ok' ? 'Done.' : 'No way there.'), message: 'Done.' });
        } },
        history: { add: () => Promise.resolve(), save: () => Promise.resolve() },
        routeResponse: () => Promise.resolve(),
        prompter: { profile: { tool_narration: 'none' }, promptTools: answer, requestTools: answer },
    };
    await new TaskAgent(agent).runLoop([{ role: 'user', content: 'Go on.' }], conversation ? null : 'Use tools.', conversation);
    return { ran, answers: asked[1].filter(turn => turn.role === 'tool') };
}

for (const conversation of [true, false]) {
    test(`what a walk that failed was for is not done, and each call has its answer (${conversation ? 'conversation' : 'task'})`, async () => {
        const { ran, answers } = await reply([walk, call('takeFromChest', { item_name: 'iron_ingot', num: 3 }), call('craftRecipe', { recipe_name: 'bucket', num: 1 })], { goToPlayer: 'failed' }, conversation);
        assert.deepEqual(ran, ['goToPlayer']);
        assert.deepEqual(answers.map(answer => answer.tool_call_id), ['goToPlayer-call', 'takeFromChest-call', 'craftRecipe-call']);
        assert.match(answers[1].content, HOLD);
        assert.match(answers[2].content, HOLD);
    });
}

test('questions, other walks and actions that do not depend on the place go on after a failed walk', async () => {
    const { ran, answers } = await reply([walk, call('modes'), call('breakBlockAt', { x: 4, y: 63, z: 1 }), call('fillBlocks', { type: 'dirt', x1: 1, y1: 64, z1: 1, x2: 2, y2: 64, z2: 2 }), call('equip', { item_name: 'iron_sword' }), call('moveAway', { distance: 5 }), call('stay', { type: 1 })], { goToPlayer: 'blocked' });
    assert.deepEqual(ran, ['goToPlayer', 'breakBlockAt', 'fillBlocks', 'equip', 'moveAway']);
    assert.doesNotMatch(answers[1].content, /NOT executed/);
    assert.match(answers[6].content, HOLD, 'a walk that is to no one place does not make up for it');
});

test('a later walk that gets there is where the rest is done', async () => {
    const { ran } = await reply([walk, call('goToCoordinates', { x: 1, y: 64, z: 9, closeness: 1 }), call('stay', { type: 1 })], { goToPlayer: 'failed' });
    assert.deepEqual(ran, ['goToPlayer', 'goToCoordinates', 'stay']);
});

test('after any other action that failed, the rest of the reply goes on', async () => {
    for (const first of [call('attack', { type: 'pig', num: 1 }), call('goToBed')]) {
        const { ran } = await reply([first, call('stay', { type: 1 })], { [first.name]: 'failed' });
        assert.deepEqual(ran, [first.name, 'stay']);
    }
});
