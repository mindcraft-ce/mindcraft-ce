// An agent card's history box follows the newest turn unless it was scrolled up to read. A box that is hidden
// (its section closed, its card minimized) loses its scroll position in a browser, so where it was read is kept
// apart from the box, and the box is put back there when it shows again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageText, pageFunctions } from './helpers/page_script.js';

const html = pageText('index.html');

// a scroll box as a browser has one: each turn is 20 px, it shows 380 px, and hidden it has no size or scroll
function historyBox() {
    return {
        dataset: { part: 'history' }, shown: true, turns: 0, top: 0,
        closest: () => ({ dataset: { agent: 'andy' } }),
        querySelector: () => null, insertAdjacentHTML() {},
        get clientHeight() { return this.shown ? 380 : 0; },
        get scrollHeight() { return this.shown ? Math.max(380, this.turns * 20) : 0; },
        get scrollTop() { return this.shown ? this.top : 0; },
        set scrollTop(value) { if (this.shown) this.top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight)); },
        set innerHTML(text) { this.turns = (text.match(/class="turn /g) || []).length; },
        hide() { this.shown = false; this.top = 0; },
    };
}

function card() {
    const box = historyBox();
    let answer = null;
    const scope = {
        historyFromEnd: {},
        socket: { emit: (_event, _name, _options, callback) => callback(answer) },
        agentEl: () => box,
        readableCommands: false, promptOpen: {}, thinkingNow: {},
        turnHTML: (_n, turn) => `<div class="turn user">${turn.content}</div>`,
        esc: (s) => s,
    };
    const fns = pageFunctions(html, ['loadHistory', 'showTyping', 'placeHistory', 'onHistoryScroll', 'onHistoryResize'], scope);
    const show = (count) => { answer = { turns: Array.from({ length: count }, (_, i) => ({ role: 'user', content: `m${i}` })) }; fns.loadHistory('andy'); };
    // the user scrolls, and the page hears of it as a browser would tell it
    const scrollTo = (top) => { box.scrollTop = top; fns.onHistoryScroll({ target: box }); };
    const reveal = () => { box.shown = true; fns.onHistoryResize([{ target: box }]); };
    const end = () => box.scrollHeight - box.clientHeight;
    return { box, show, scrollTo, reveal, end, scope, ...fns };
}

test('a history shown again after it was hidden is back at its newest turn, and keeps following', () => {
    const c = card();
    c.show(50);
    assert.equal(c.box.scrollTop, c.end());
    c.box.hide();
    c.show(50); // the same turns, asked for while it is hidden
    c.reveal();
    assert.equal(c.box.scrollTop, c.end());
    c.show(51);
    assert.equal(c.box.scrollTop, c.end(), 'a new turn is followed');
});

test('new turns that come while it is hidden are at the end when it shows', () => {
    const c = card();
    c.show(50);
    c.box.hide();
    c.show(60);
    c.reveal();
    assert.equal(c.box.scrollTop, c.end());
});

test('a history scrolled up to read is back at the same place after it was hidden', () => {
    const c = card();
    c.show(50);
    c.scrollTo(100);
    const fromEnd = c.end() - 100;
    c.box.hide();
    c.reveal();
    assert.equal(c.end() - c.box.scrollTop, fromEnd);
    c.show(55); // still reading: new turns don't move what is read
    assert.equal(c.end() - c.box.scrollTop, fromEnd);
    c.scrollTo(c.end() - 10); // close enough to the end to follow again
    c.show(56);
    assert.equal(c.box.scrollTop, c.end());
});
