// A provider answers a failed request with a line of its own ("My brain disconnected, try again." and the like).
// In place of a picture's description, that is a failed look.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Prompter } from '../src/models/prompter.js';
import { VisionInterpreter } from '../src/agent/vision/vision_interpreter.js';
import { setSettings } from '../src/agent/settings.js';

const root = process.cwd();
const temporary = mkdtempSync(path.join(tmpdir(), 'mindcraft-vision-failed-'));
test.before(() => process.chdir(temporary));
test.after(() => { process.chdir(root); rmSync(temporary, { recursive: true, force: true }); });

/** An agent whose vision model answers with `reply`. */
function agentSeeing(reply) {
    setSettings({ base_profile: 'assistant', num_examples: 0 });
    const agent = { name: 'TestBot', blocked_actions: [], history: { memory: '', getHistory: () => [] }, bot: { blockAtCursor: () => null } };
    agent.prompter = new Prompter(agent, { name: 'TestBot', model: 'ollama/test', cooldown: 0 });
    agent.prompter.replaceStrings = text => Promise.resolve(text);
    agent.prompter.vision_model = { sendVisionRequest: () => Promise.resolve(reply) };
    return agent;
}

for (const reply of ['My brain disconnected, try again.', 'Vision is only supported by certain models.', 'An unexpected error occurred, please try again.']) {
    test(`"${reply}" is no description of a screenshot`, async () => {
        await assert.rejects(agentSeeing(reply).prompter.requestVision([], 'Describe.', Buffer.from([1])), { message: reply });
    });
}

test('a look command says that its picture failed, and gives the description of one that did not', async t => {
    t.mock.method(console, 'warn', () => {});
    const look = async reply => {
        const eyes = new VisionInterpreter(agentSeeing(reply), () => class { ready = Promise.resolve(); });
        mkdirSync(eyes.fp, { recursive: true });
        writeFileSync(path.join(eyes.fp, 'shot.jpg'), 'picture');
        return await eyes.analyzeImage('shot');
    };
    assert.equal(await look('My brain disconnected, try again.'), 'Error reading image: My brain disconnected, try again.');
    assert.equal(await look('A cow on a hill.'), 'A cow on a hill.\nNo block in center view');
});
