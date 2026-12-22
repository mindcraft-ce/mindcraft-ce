// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Prompter } from '../src/models/prompter.js';
import { setSettings } from '../src/agent/settings.js';

const root = process.cwd();
let temporary;
test.before(() => { temporary = mkdtempSync(path.join(tmpdir(), 'prompt-log-')); process.chdir(temporary); });
test.after(() => { process.chdir(root); rmSync(temporary, { recursive: true, force: true }); });

// requestTools logs the conversation only when log_all_prompts is on, and building the
// logged form (a structuredClone + compactBuildingInspections of the whole history) is
// expensive — so it is only built when logging is on, never on the default-off path.
// These spy on the file write to confirm a log is produced exactly when logging is on, and count the copies made
// of the conversation to confirm the logged form is not built otherwise.
// setSettings replaces the whole settings object, so each test sets everything it needs.
function baseSettings(logAllPrompts) {
    setSettings({
        base_profile: 'assistant', num_examples: 0, blocked_actions: [], use_xml_prompts: false,
        building_tools: true, log_all_prompts: logAllPrompts,
    });
}

function spyPrompter() {
    const agent = { name: 'TestBot', history: { memory: '' }, blocked_actions: [], self_prompter: { isStopped: () => true } };
    const prompter = new Prompter(agent, { name: 'TestBot', model: 'ollama/test', cooldown: 0, use_function_calling: false });
    // Stub the model's transport so requestTools completes without a server. Ollama
    // providers go through provider.send(chat_endpoint, pack).
    prompter.chat_model.send = async () => ({ message: { content: 'done' }, done_reason: 'stop' });
    prompter.code_model = prompter.chat_model;
    // Spy on the file write rather than the filesystem: _saveToFile writes relative to
    // the source tree, not the working directory.
    let writes = 0;
    prompter._saveToFile = async () => { writes++; };
    return { prompter, writes: () => writes };
}

test('a building-tools request writes no log when log_all_prompts is off', async () => {
    baseSettings(false);
    const { prompter, writes } = spyPrompter();
    await prompter.requestTools([{ role: 'user', content: 'hi' }], 'system', [], null, prompter.chat_model, 'task');
    assert.equal(writes(), 0, 'no log written when logging is off');
});

test('a building-tools request writes a log when log_all_prompts is on', async () => {
    baseSettings(true);
    const { prompter, writes } = spyPrompter();
    await prompter.requestTools([{ role: 'user', content: 'hi' }], 'system', [], null, prompter.chat_model, 'task');
    assert.ok(writes() > 0, 'a log is written when logging is on');
});

// How many copies of the conversation one request makes. It makes one for itself whether or not prompts are logged;
// the logged form is another, and only a log that is written needs it.
async function copiesMade(t, logAllPrompts) {
    baseSettings(logAllPrompts);
    const { prompter } = spyPrompter();
    const clone = t.mock.method(globalThis, 'structuredClone');
    await prompter.requestTools([{ role: 'user', content: 'hi' }], 'system', [], null, prompter.chat_model, 'task');
    clone.mock.restore();
    return clone.mock.callCount();
}

test('the logged form is copied only when the log is written', async t => {
    assert.equal(await copiesMade(t, false), await copiesMade(t, true) - 1);
});
