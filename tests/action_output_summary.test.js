import test from 'node:test';
import assert from 'node:assert/strict';
import { ActionManager } from '../src/agent/action_runtime.js';

test('long action output collapses repeated lines and keeps the end', () => {
    const bot = { output: '', interrupt_code: false };
    const agent = { bot, clearBotLogs() { bot.output = ''; }, requestInterrupt() {} };
    const manager = new ActionManager(agent);
    const repeated = Array.from({ length: 200 }, (_, i) => `Placing block at ${i}, 64, 0`).join('\n');
    const tail = `Done: placed ${200} blocks`;
    bot.output = `${repeated}\n${tail}`;
    const summary = manager.getBotOutputSummary();
    assert.match(summary, /more lines like this/);
    assert.match(summary, /Done: placed 200 blocks/);
    assert.equal(bot.output, '');
    assert.ok(summary.length <= 4010);
});

test('short action output is returned unchanged', () => {
    const bot = { output: 'placed 1 block', interrupt_code: false };
    const agent = { bot, clearBotLogs() { bot.output = ''; }, requestInterrupt() {} };
    const manager = new ActionManager(agent);
    assert.equal(manager.getBotOutputSummary(), 'placed 1 block');
});
