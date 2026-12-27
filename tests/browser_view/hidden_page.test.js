// The page in a tab nobody looks at (page/hidden.js): what the bot's side goes on sending must not pile up there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { keepUpWhileHidden } from '../../src/agent/browser_view/page/hidden.js';

test('a hidden page goes on with its motions as it hears of new ones, and a shown one leaves that to its frames', () => {
    let hear, updates = 0;
    const page = { hidden: false };
    keepUpWhileHidden({ onAny: fn => { hear = fn; } }, { update: () => { updates++; } }, page);
    hear('position');
    assert.equal(updates, 0);
    page.hidden = true;
    hear('position');
    hear('entity');
    assert.equal(updates, 2);
});
