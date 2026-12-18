// The NPC system was removed. A profile that still has an `npc` block loads, and says once that the block does
// nothing now, rather than quietly stopping the goals it set.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setSettings } from '../src/agent/settings.js';
import { Prompter } from '../src/models/prompter.js';

function load(t, profile) {
    setSettings({ base_profile: 'assistant', num_examples: 0 });
    t.after(() => setSettings({}));
    const warnings = t.mock.method(console, 'warn', () => {});
    new Prompter({ name: 'TestBot', blocked_actions: [] }, { name: 'TestBot', model: 'ollama/test', cooldown: 0, ...profile });
    return warnings.mock.calls.map(call => call.arguments.join(' '));
}

test('a profile with an npc block is warned about', t => {
    const warnings = load(t, { npc: { goals: ['wooden_pickaxe'], do_routine: true } });
    const npc = warnings.filter(text => /\bnpc\b/.test(text));
    assert.equal(npc.length, 1);
    assert.match(npc[0], /TestBot/);
    assert.match(npc[0], /no longer/);
});

test('a profile without one is not', t => {
    assert.deepEqual(load(t, {}).filter(text => /\bnpc\b/.test(text)), []);
});
