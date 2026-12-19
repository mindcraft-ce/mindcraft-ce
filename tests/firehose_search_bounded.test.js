// A search of the firehose does a bounded amount of work per request: one with few or no matches in a long log
// answers with what it found so far and a place to carry on from, instead of reading the whole log while the
// MindServer can do nothing else. Opening a saved log for the first time reads it without blocking either.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as firehose from '../src/mindcraft/firehose.js';

const root = mkdtempSync(path.join(tmpdir(), 'ce-firehose-search-'));
after(() => {
    firehose.closeFirehose();
    rmSync(root, { recursive: true, force: true });
});

const EVENTS = 120000;
const NEEDLE_AT = 7; // the one match, near the start of the log, so a search has to come a long way back

test('a search with a match far back answers in steps, each with a place to carry on from', () => {
    firehose.startFirehose(path.join(root, 'working.jsonl'));
    for (let n = 0; n < EVENTS; n++) firehose.logEvent(n % 2 ? 'andy' : 'jill', n === NEEDLE_AT ? 'the needle' : `hay ${n}`);

    const pages = [];
    let before;
    do {
        const page = firehose.firehosePage({ text: 'needle', before });
        pages.push(page);
        before = page.next;
    } while (before > 0 && pages.length < 100);
    assert.ok(pages.length > 1, 'the whole log was read for one request');
    for (const page of pages.slice(0, -1)) {
        assert.deepEqual(page.events, []);
        assert.equal(page.partial, true);
        assert.ok(page.next > 0);
    }
    assert.deepEqual(pages.at(-1).events.map(event => [event.n, event.text]), [[NEEDLE_AT, 'the needle']]);
    assert.equal(pages.at(-1).next, 0);
    assert.equal(pages.at(-1).total, EVENTS);

    // a page that fills is not partial, and an unfiltered page is one read
    const full = firehose.firehosePage({ from: ['andy'], limit: 10 });
    assert.equal(full.events.length, 10);
    assert.equal(full.partial, false);
    assert.equal(firehose.firehosePage({ limit: 5 }).events.length, 5);
});

test('a saved log is opened without blocking the event loop', async () => {
    const saved = path.join(root, 'saved.jsonl');
    const lines = [];
    for (let n = 0; n < EVENTS; n++) lines.push(JSON.stringify({ n, time: n, from: 'andy', text: `line ${n} `.padEnd(80, '.') }));
    writeFileSync(saved, lines.join('\n') + '\n');
    let ticks = 0;
    const ticker = setInterval(() => { ticks++; }, 0);
    try {
        const page = await firehose.savedFirehosePage(saved, { limit: 3 });
        assert.deepEqual(page.events.map(event => event.n), [EVENTS - 3, EVENTS - 2, EVENTS - 1]);
        assert.equal(page.total, EVENTS);
    } finally {
        clearInterval(ticker);
    }
    assert.ok(ticks > 1, `the event loop ran ${ticks} times while the log was read`);
});
