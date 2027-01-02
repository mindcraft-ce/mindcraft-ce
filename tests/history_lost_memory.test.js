// A summary far shorter than the long memory it would replace has lost most of it: it is asked for again. And the
// memories replaced lately stay on disk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { History } from '../src/agent/history.js';
import { setSettings } from '../src/agent/settings.js';
import { tempDir } from './helpers/temp_dir.js';

const LONG = 'The base is at 42, 69, 64. '.repeat(100).trim(); // 2,699 characters
const LOST = 'I can\'t tell what you mean, and there is no memory text to update.';
const EARLIER = './bots/Andy/earlier_memories.json';

function bot(t, summaries, { memory = LONG, max_memory_chars = 4000 } = {}) {
    const root = process.cwd();
    process.chdir(tempDir('history-lost-'));
    t.after(() => { process.chdir(root); setSettings({}); });
    t.mock.method(console, 'log', () => {});
    const errors = t.mock.method(console, 'error', () => {});
    setSettings({ max_messages: 2, max_memory_chars });
    const history = new History({ name: 'Andy', prompter: { promptMemSaving: () => Promise.resolve(summaries.shift()) } });
    history.memory = memory;
    const say = async text => { history.add('Steve', text); await history.compacting; };
    const earlier = () => (existsSync(EARLIER) ? JSON.parse(readFileSync(EARLIER, 'utf8')).map(kept => kept.memory) : []);
    return { history, errors, say, earlier };
}

test('a summary that lost a long memory is refused, and the next turn asks again', async t => {
    const whole = LONG.replace('42', '43');
    const { history, errors, say } = bot(t, [LOST, whole]);
    await say('one');
    await say('two');
    assert.equal(history.memory, LONG);
    assert.equal(history.turns.length, 2, 'the turns wait for a real summary');
    assert.match(String(errors.mock.calls[0].arguments[1]), /66 characters.* 2699/);
    await say('three');
    assert.equal(history.memory, whole);
});

test('a memory that keeps coming back short is meant to be: the third in a row is taken', async t => {
    const { history, say, earlier } = bot(t, ['short', 'short', 'short']);
    await say('one'); await say('two'); await say('three');
    assert.equal(history.memory, LONG);
    await say('four');
    assert.equal(history.memory, 'short');
    assert.deepEqual(earlier(), [LONG], 'what it replaced can still be read');
});

test('a memory shrinks freely when it was short, was only cut by half, or has a new limit to keep', async t => {
    const note = 'x'.repeat(1400);
    for (const [memory, summary, max_memory_chars] of [[note, 'short', 4000], [LONG, note, 4000], [LONG, 'y'.repeat(800), 1600]])
        await t.test(`${memory.length} to ${summary.length}, asked for ${max_memory_chars}`, async t => {
            const { history, say } = bot(t, [summary], { memory, max_memory_chars });
            await say('one'); await say('two');
            assert.equal(history.memory, summary);
        });
});

test('the last ten memories that were replaced are kept on disk, the newest last', async t => {
    const memories = Array.from({ length: 13 }, (_, i) => `memory ${i}`);
    const { history, say, earlier } = bot(t, memories.slice(1), { memory: '' });
    await say('one');
    for (let i = 1; i < memories.length; i++) { await say('more'); await say('and more'); }
    assert.equal(history.memory, 'memory 12');
    assert.deepEqual(earlier(), memories.slice(2, 12));
    assert.ok(JSON.parse(readFileSync(EARLIER, 'utf8')).every(kept => Date.now() - kept.replaced_at < 60_000));
});
