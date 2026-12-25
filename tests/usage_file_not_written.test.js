// The usage file only serves a restart. When it can't be written, on a full disk say, the reply it counts is kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { UsageMeter } from '../src/models/usage.js';

test('a usage file that can\'t be written loses no reply, and is written again once it can be', async t => {
    const dir = mkdtempSync(path.join(tmpdir(), 'usage-file-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const warned = t.mock.method(console, 'warn', () => {});
    // A file stands where the folder would go.
    const folder = path.join(dir, 'bots'), file = path.join(folder, 'usage.json');
    writeFileSync(folder, '');
    const replies = ['one', 'two', 'three'].map(content => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    const meter = new UsageMeter({ tokens_per_hour: 40 }, { file });
    const model = meter.instrument({ openai: { chat: { completions: { create: () => Promise.resolve(replies.shift()) } } } });
    const ask = async () => (await model.openai.chat.completions.create({})).choices[0].message.content;
    assert.deepEqual([await ask(), await ask()], ['one', 'two']);
    assert.equal(meter.snapshot().tokens_last_hour, 30, 'they are counted all the same');
    assert.equal(warned.mock.callCount(), 1, 'said once, not with every request');
    rmSync(folder);
    assert.equal(await ask(), 'three');
    assert.ok(existsSync(file));
    await assert.rejects(ask(), { code: 'budget_exhausted' });
});
