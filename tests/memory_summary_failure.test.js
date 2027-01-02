// A summary request that failed comes back from the provider as its failure reply ("My brain disconnected, try
// again." and the like). That reply is not a summary: the request counts as failed, nothing goes into memory,
// and the turns stay for the next try.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setSettings } from '../src/agent/settings.js';
import { Prompter } from '../src/models/prompter.js';
import { History } from '../src/agent/history.js';
import { strictFormat } from '../src/utils/text.js';

function setup(t, replies) {
    const root = process.cwd();
    const dir = mkdtempSync(path.join(tmpdir(), 'ce-summary-failure-'));
    process.chdir(dir);
    t.after(() => { process.chdir(root); setSettings({}); rmSync(dir, { recursive: true, force: true }); });
    setSettings({ base_profile: 'assistant', num_examples: 0, max_messages: 2, max_memory_chars: 4000 });
    t.mock.method(console, 'log', () => {});
    const errors = t.mock.method(console, 'error', () => {});
    const agent = { name: 'Andy', blocked_actions: [], };
    agent.prompter = new Prompter(agent, { name: 'Andy', model: 'ollama/test', cooldown: 0 });
    let asked = 0;
    const turns = [];
    agent.prompter.chat_model = { sendRequest: sent => { turns.push(sent); return Promise.resolve(replies[asked++]); } };
    agent.history = new History(agent);
    agent.history.max_messages = 2;
    agent.history.summary_chunk_size = 1;
    return { history: agent.history, errors, turns, asked: () => asked };
}

for (const reply of ['My brain disconnected, try again.', 'I thought too hard, sorry, try again.',
    'An unexpected error occurred, please try again.', 'No response from Claude.', 'No response received.']) {
    test(`"${reply}" from a summary request is a failure, not a memory`, async t => {
        const { history, errors } = setup(t, [reply, 'Steve asked for wood.']);
        history.memory = 'what I knew before';
        history.add('Steve', 'get wood');
        history.add('Andy', 'on it');
        await history.compacting;
        assert.equal(history.memory, 'what I knew before');
        assert.deepEqual(history.turns.map(turn => turn.content), ['Steve: get wood', 'on it']);
        assert.ok(errors.mock.calls.some(call => String(call.arguments[0]).includes('Error compacting history')));

        // The next turn tries again, and a real summary takes the turns.
        history.add('Steve', 'thanks');
        await history.compacting;
        assert.equal(history.memory, 'Steve asked for wood.');
    });
}

test('the request for a summary ends on a message that asks for it', async t => {
    const { history, turns } = setup(t, ['Steve asked for wood.']);
    history.add('Steve', 'get wood');
    history.add('Andy', 'on it');
    await history.compacting;
    // A provider that takes no request without a message gets this one, and not a placeholder the model has to make sense of.
    assert.deepEqual(strictFormat(turns[0]), [{ role: 'user', content: 'Write the updated memory text.' }]);
});
