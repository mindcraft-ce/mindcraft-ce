// The History page keeps the turns it has and merges each newer page into them by turn number. A bot's history
// can also get shorter (a loaded session, a bot made again under the same name, a compaction that was counted
// twice for a moment), and then the turns past its new total are not its turns any more.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageText, pageFunctions } from './helpers/page_script.js';

const html = pageText('history.html');

const turn = (n, content = `turn ${n}`) => ({ n, role: 'user', content: `ann: ${content}`, live: true });
const range = (from, to, content) => Array.from({ length: to - from }, (_, i) => turn(from + i, content));

function historyPage() {
    let answer = null;
    const scope = {
        viewing: '', selected: 'bot', bots: [], turns: [], next: 0, total: 0, loading: false, generation: 0,
        PAGE: 100, sessionNow: null,
        restarts: 0,
        socket: { timeout: () => ({ emit: (_event, _session, _options, callback) => callback(null, answer) }) },
        box: { innerHTML: '' },
        atEnd: () => true,
        drawBots() {}, drawBar() {}, draw() {},
        showSessions() {},
        restart() { scope.restarts++; },
    };
    const fns = pageFunctions(html, ['load', 'onSessionStatus'], scope);
    const reply = (turns, total) => { answer = { bots: [{ name: 'bot', total }], bot: 'bot', turns, next: turns[0]?.n ?? 0, total }; fns.load(false); };
    return { scope, reply, ...fns };
}

test('turns at or past the new total are dropped', () => {
    const page = historyPage();
    page.reply(range(0, 10), 10);
    assert.equal(page.scope.turns.length, 10);

    // the same bot name, now with a shorter history
    page.reply(range(0, 4, 'new'), 4);
    assert.deepEqual(page.scope.turns.map(t => t.n), [0, 1, 2, 3]);
    assert.ok(page.scope.turns.every(t => t.content.endsWith('new')));
    assert.equal(page.scope.total, 4);
});

test('a compaction counted twice for a moment leaves no duplicates behind', () => {
    const page = historyPage();
    page.reply(range(0, 30), 30);
    // the chunk is in histories/ before memory.json is saved without it: five turns are counted twice
    page.reply([...range(0, 30), ...range(30, 35, 'duplicate')], 35);
    assert.equal(page.scope.turns.length, 35);
    page.reply(range(0, 30), 30);
    assert.deepEqual(page.scope.turns.map(t => t.n), range(0, 30).map(t => t.n));
});

test('the live view starts again when another session is loaded or the session ends', () => {
    const page = historyPage();
    page.onSessionStatus({ name: 'a', saved: 1, autosave: true, busy: false });
    assert.equal(page.scope.restarts, 0, 'the first status only says how things are');
    page.onSessionStatus({ name: 'a', saved: 2, autosave: true, busy: false }); // an autosave
    assert.equal(page.scope.restarts, 0);
    page.onSessionStatus({ name: 'a', saved: 2, autosave: false, busy: true });
    page.onSessionStatus({ name: 'a', saved: 3, autosave: true, busy: false }); // the same session loaded again
    assert.equal(page.scope.restarts, 1);
    page.onSessionStatus({ name: 'b', saved: 4, autosave: true, busy: false });
    assert.equal(page.scope.restarts, 2);
    page.onSessionStatus({ name: null, saved: null, autosave: false, busy: false }); // ended
    assert.equal(page.scope.restarts, 3);

    // a saved session being read is not the one that changed
    page.scope.viewing = 'old';
    page.onSessionStatus({ name: 'c', saved: 5, autosave: true, busy: false });
    assert.equal(page.scope.restarts, 3);
});
