// A model asked again for a tool's code is told what was wrong with the code it gave, and the model that asked for
// the tool is told why there is none.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CodeAgent } from '../src/agent/agents/code.js';
import GenerateAugment from '../src/agent/commands/tools/generateAugment.js';
import { setSettings } from '../src/agent/settings.js';

const reply = (function_body, extra = {}) => JSON.stringify({ thought: '', function_body, is_complete: true, ...extra });

function agentReplying(...replies) {
    setSettings({ allow_insecure_coding: true, code_timeout_mins: 1 });
    const asked = [];
    return { asked, bot: { interrupt_code: false }, prompter: {
        code_model: 'test-model',
        requestTools: messages => {
            asked.push(messages.at(-1).content);
            const next = replies[Math.min(asked.length, replies.length) - 1];
            return next instanceof Error ? Promise.reject(next) : Promise.resolve([next]);
        },
    } };
}
const spec = { augment_name: 'probe', description: 'A probe.', parameters: [], task_context: 'test' };

test('each retry carries what was wrong with the attempt before it', async () => {
    const agent = agentReplying(
        new Error('503 from the provider'),
        reply('', { is_complete: false, error_analysis: 'no skill opens a barrel' }),
        reply('const a = 1;'));
    const tool = await new CodeAgent(agent).generateAugment(spec);
    assert.equal(tool.name, 'probe');
    assert.doesNotMatch(agent.asked[0], /PREVIOUS ATTEMPT/);
    assert.match(agent.asked[1], /PREVIOUS ATTEMPT FAILED:\n.*503 from the provider/);
    assert.match(agent.asked[2], /PREVIOUS ATTEMPT FAILED:\n.*no skill opens a barrel/);
    assert.doesNotMatch(agent.asked[2], /503/, 'only the last failure is told');
});

test('a request that took too long is an attempt that failed, and not a stop', async () => {
    // What AbortSignal.timeout gives as its reason, which is what the prompter rejects with.
    const agent = agentReplying(new DOMException('The operation was aborted due to timeout', 'TimeoutError'), reply('const a = 1;'));
    assert.ok(await new CodeAgent(agent).generateAugment(spec));
    assert.match(agent.asked[1], /PREVIOUS ATTEMPT FAILED:\n.*timeout/);
});

test('code that does not parse is told as such', async () => {
    const agent = agentReplying(reply('const = ;'), reply('const a = 1;'));
    assert.ok(await new CodeAgent(agent).generateAugment(spec));
    assert.match(agent.asked[1], /PREVIOUS ATTEMPT FAILED:\n.*(Unexpected token|SyntaxError)/);
});

test('the model that asked for the tool is told the last failure', async () => {
    const agent = agentReplying(reply('', { is_complete: false, error_analysis: 'no skill opens a barrel' }));
    const said = await new GenerateAugment().execute(agent, 'probe', 'A probe.', '[]', '');
    assert.equal(agent.asked.length, 3);
    assert.match(said, /^Failed to generate augment "probe".*no skill opens a barrel/);
});
