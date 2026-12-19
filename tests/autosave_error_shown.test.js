// When the session's autosave fails, the MindServer says why in session-status (autosave_error), and the page's
// footer shows it in place of the time of the last save, which is then hours old.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageText, pageFunctions } from './helpers/page_script.js';

const html = pageText('index.html');

function footer() {
    const els = {};
    const el = () => {
        const classes = new Set();
        return {
            checked: false, disabled: false, title: '', textContent: '',
            classList: { toggle: (c, on) => (on ?? !classes.has(c)) ? classes.add(c) : classes.delete(c), has: (c) => classes.has(c) },
        };
    };
    for (const id of ['autosaveBox', 'autosaveLabel', 'saveBtn', 'loadBtn', 'endBtn', 'sessionText', 'savedText']) els[id] = el();
    return els;
}

function draw(state) {
    const els = footer();
    const scope = { sessionState: state, currentAgents: [{ name: 'bot' }], byId: (id) => els[id], Date };
    pageFunctions(html, ['drawSession'], scope).drawSession();
    return els;
}

test('a failed autosave shows in the footer, with its reason', () => {
    const els = draw({ name: 'run', saved: Date.now() - 3 * 3600e3, autosave: true, busy: false, autosave_error: 'Refusing to follow symbolic link: bots/a/link' });
    assert.match(els.savedText.textContent, /autosave failed/i);
    assert.match(els.savedText.title, /symbolic link/);
    assert.equal(els.savedText.classList.has('error'), true);
});

test('with no autosave error, the footer shows when the session was saved', () => {
    for (const autosave_error of [undefined, null, '']) {
        const els = draw({ name: 'run', saved: Date.now(), autosave: true, busy: false, autosave_error });
        assert.match(els.savedText.textContent, /^saved /);
        assert.equal(els.savedText.classList.has('error'), false);
    }
});
