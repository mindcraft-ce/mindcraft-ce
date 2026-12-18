// An agent card's hands and armor are drawn from each state update, which comes every second. Drawing them
// again starts each icon's fallback chain over, so they are only drawn again when what is worn changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageText, pageFunctions } from './helpers/page_script.js';

const html = pageText('index.html');

function element() {
    const el = { dataset: {}, writes: 0, _html: '' };
    Object.defineProperty(el, 'innerHTML', {
        get() { return this._html; },
        set(value) { this._html = value; this.writes++; },
    });
    return el;
}

test('hands and armor are drawn again only when the equipment changes', () => {
    const hands = element(), armor = element();
    const scope = {
        agentEl: (_name, part) => ({ hands, armor })[part] ?? null,
        setIcons() {}, applyModes() {}, showTyping() {}, loadHistory() {},
        slotHTML: (item, _count, title) => `<${title}:${item ?? ''}>`,
        thinkingNow: {}, historyOpen: {},
        pretty: (s) => s,
    };
    const { applyState } = pageFunctions(html, ['applyState'], scope);
    const state = (mainHand) => ({ inventory: { equipment: { mainHand, offHand: null, helmet: 'iron_helmet', chestplate: null, leggings: null, boots: null } } });

    applyState('bot', state('stone_pickaxe'));
    applyState('bot', state('stone_pickaxe'));
    applyState('bot', state('stone_pickaxe'));
    assert.equal(hands.writes, 1);
    assert.equal(armor.writes, 1);
    assert.match(hands.innerHTML, /main hand:stone_pickaxe/);

    applyState('bot', state('iron_sword'));
    assert.equal(hands.writes, 2);
    assert.match(hands.innerHTML, /main hand:iron_sword/);
});
