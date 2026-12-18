// An agent's view is its browser viewer in an iframe. While the view is hidden the iframe must not stay
// connected to the viewer, or the agent keeps streaming the world to a page that shows nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageText, pageFunctions } from './helpers/page_script.js';

const html = pageText('index.html');

function element(extra = {}) {
    const attributes = new Map();
    return {
        hidden: false, dataset: {}, disabled: false, title: '', textContent: '', innerHTML: '',
        classList: { toggle() {}, add() {}, remove() {} },
        getAttribute: (name) => attributes.has(name) ? attributes.get(name) : null,
        setAttribute: (name, value) => attributes.set(name, String(value)),
        removeAttribute: (name) => attributes.delete(name),
        hasAttribute: (name) => attributes.has(name),
        set src(value) { attributes.set('src', String(value)); },
        get src() { return attributes.get('src') ?? ''; },
        ...extra,
    };
}

test('hiding an agent\'s view disconnects its iframe from the viewer, and showing it connects again', () => {
    const parts = { view: element(), viewStatus: element(), body: element(), viewImg: element(), viewFrame: element(), eyeBtn: element() };
    const agent = { name: 'bot', in_game: true, view_on: true, viewer_available: true, viewerPort: 3000, render_bot_view: true };
    const scope = {
        currentAgents: [agent], views: {},
        agentEl: (_name, part) => parts[part] ?? null,
        viewerPortOf: (a) => a?.in_game && a.render_bot_view ? a.viewerPort : null,
        viewWanted: (a) => a.in_game && a.view_on === true && a.render_bot_view,
        agentSettings: { bot: { render_bot_view: true } },
        EYE: 'eye', EYE_OFF: 'eye-off',
        window: { location: { protocol: 'http:', hostname: 'localhost' } },
        Date,
    };
    const { applyView } = pageFunctions(html, ['applyView'], scope);

    applyView('bot');
    assert.equal(parts.viewFrame.getAttribute('src'), 'http://localhost:3000');

    agent.view_on = false;
    applyView('bot');
    assert.equal(parts.view.hidden, true);
    assert.equal(parts.viewFrame.getAttribute('src'), null, 'the hidden iframe is still connected');

    agent.view_on = true;
    applyView('bot');
    assert.equal(parts.viewFrame.getAttribute('src'), 'http://localhost:3000');
});
