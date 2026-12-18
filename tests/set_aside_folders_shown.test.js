// Loading a session, or ending one with its bots removed, moves the bots' working folders aside rather than
// deleting them, and the MindServer names them in its answer (set_aside). The page tells the user, once, where
// they went, in the dialog that did it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageText, pageFunctions } from './helpers/page_script.js';

const html = pageText('index.html');

function dialogPage(answer) {
    const els = new Proxy({}, {
        get: (all, id) => all[id] ??= (() => {
            const classes = new Set();
            return { value: '', textContent: '', checked: false, disabled: false, hidden: false,
                classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), has: (c) => classes.has(c) } };
        })(),
    });
    const scope = {
        els, byId: (id) => els[id],
        socket: { emit: (_event, _options, callback) => callback(answer) },
        loadDialog: { closed: 0, close() { this.closed++; } },
        endDialog: { closed: 0, close() { this.closed++; } },
        readWorld: () => ({}),
    };
    els.loadName.value = 'run';
    pageFunctions(html, ['setAsideNote', 'loadSession', 'endSession'], scope);
    return scope;
}

test('a load that set folders aside says where they are, and leaves its dialog open to be read', () => {
    const page = dialogPage({ success: true, name: 'run', failed: [], set_aside: ['andy.replaced-1765000000000', 'bob.replaced-1765000000001'] });
    page.loadSession();
    assert.equal(page.loadDialog.closed, 0);
    const note = page.els.loadStatus.textContent;
    assert.match(note, /andy\.replaced-1765000000000/);
    assert.match(note, /bob\.replaced-1765000000001/);
    assert.match(note, /bots folder/);
    assert.equal(page.els.loadStatus.classList.has('error'), false);
    assert.equal(page.els.loadGo.hidden, true, 'nothing left to press but Close');
});

test('a load that set nothing aside closes as before', () => {
    for (const set_aside of [[], undefined]) {
        const page = dialogPage({ success: true, name: 'run', failed: [], set_aside });
        page.loadSession();
        assert.equal(page.loadDialog.closed, 1);
    }
});

test('ending a session with its bots removed says where their folders are', () => {
    const page = dialogPage({ success: true, ended: 'run', saved: true, removed: true, set_aside: ['andy.removed-1765000000000'] });
    page.endSession();
    assert.equal(page.endDialog.closed, 0);
    assert.match(page.els.endStatus.textContent, /andy\.removed-1765000000000/);
    assert.equal(page.els.endGo.hidden, true);

    const kept = dialogPage({ success: true, ended: 'run', saved: true, removed: false, set_aside: [] });
    kept.endSession();
    assert.equal(kept.endDialog.closed, 1);
});

test('the dialogs offer their button again when opened next time', () => {
    for (const name of ['openLoadDialog', 'openEndDialog']) {
        assert.match(html.slice(html.indexOf(`function ${name}(`), html.indexOf(`function ${name}(`) + 1200), /Go'\)\.hidden = false/, name);
    }
});
