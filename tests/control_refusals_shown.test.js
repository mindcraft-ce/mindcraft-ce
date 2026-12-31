// The MindServer turns some requests down: while a session is being saved or loaded, or while an agent is being
// made or removed. It answers each request with {success: false, error}, and the page says so and leaves things
// as they are, rather than acting as if the request was done.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageText, pageFunctions } from './helpers/page_script.js';

const html = pageText('index.html');
const BUSY = 'A session is being saved or loaded.';

// a socket whose MindServer answers every request with `answer`
function answering(answer) {
    const sent = [];
    return {
        sent,
        emit(event, ...args) {
            sent.push([event, ...args]);
            const callback = args.at(-1);
            if (typeof callback === 'function') callback(answer);
        },
    };
}
function element() {
    const classes = new Set();
    return {
        value: '', textContent: '', title: '', disabled: false, checked: false, isConnected: true,
        classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), has: (c) => classes.has(c) },
    };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

function page(answer) {
    const els = new Proxy({}, { get: (all, id) => all[id] ??= element() });
    const cards = new Proxy({}, { get: (all, key) => all[key] ??= element() });
    const scope = {
        socket: answering(answer),
        els, cards,
        byId: (id) => els[id],
        agentEl: (name, part) => cards[`${name}:${part}`],
        currentAgents: [{ name: 'andy', view_on: false, in_game: false, socket_connected: false }],
        views: {}, applied: [],
        applyView: (n) => scope.applied.push(n),
        confirm: () => true,
        setTimeout: () => 0,
        sessionState: { name: 'run', autosave: true },
        drawn: 0,
        drawSession() { scope.drawn++; els.autosaveBox.checked = !!scope.sessionState.autosave; els.savedText.textContent = 'saved 1:00'; els.savedText.classList.remove('error'); },
        URL,
    };
    const names = ['showRefusal', 'agentRequest', 'restartAgent', 'disconnectAgent', 'startAgent', 'removeAgent', 'toggleView', 'toggleAutosave'];
    pageFunctions(html, names, scope);
    return scope;
}

test('a refused restart, stop, start or removal is said on the agent\'s card', async () => {
    for (const act of ['restartAgent', 'disconnectAgent', 'startAgent', 'removeAgent']) {
        const p = page({ success: false, error: BUSY });
        p[act]('andy');
        await settle();
        assert.equal(p.socket.sent.length, 1, act);
        assert.equal(typeof p.socket.sent[0].at(-1), 'function', `${act} asks for an answer`);
        const line = p.cards['andy:message'];
        assert.equal(line.textContent, BUSY, act);
        assert.equal(line.classList.has('error'), true, act);
    }
    const ok = page({ success: true });
    ok.restartAgent('andy');
    await settle();
    assert.equal(ok.cards['andy:message'].textContent, '');
});

test('a refused start lets the Connect button be pressed again at once', async () => {
    const p = page({ success: false, error: BUSY });
    const button = element();
    p.startAgent('andy', button);
    await settle();
    assert.equal(button.disabled, false);
    assert.equal(button.title, 'Connect');
});

test('a refused view switch puts the view back', async () => {
    const p = page({ success: false, error: BUSY });
    p.toggleView('andy');
    await settle();
    assert.equal(p.currentAgents[0].view_on, false);
    assert.equal(p.cards['andy:message'].textContent, BUSY);
});

test('a refused autosave switch puts the box back and says why', () => {
    const p = page({ success: false, error: BUSY });
    p.els.autosaveBox.checked = false; // switched off by the user
    p.toggleAutosave(p.els.autosaveBox);
    assert.equal(p.els.autosaveBox.checked, true);
    assert.equal(p.els.savedText.textContent, BUSY);
    assert.equal(p.els.savedText.classList.has('error'), true);
});

test('settings the MindServer turns down keep the dialog open with the reason', () => {
    const scope = {
        socket: answering({ success: false, error: "Agent 'andy' has an operation in progress." }),
        settingsAgent: 'andy', originalSettings: { load_memory: true, profile: { name: 'andy' } },
        settingsSpec: { load_memory: { default: false } },
        readProfileForm: () => ({ name: 'andy', model: 'm' }), readForm: () => ({ host: 'h' }),
        closed: 0, settingsDialog: { close() { scope.closed++; } },
        onSettingsInput() {}, askSetup() {},
    };
    const els = new Proxy({}, { get: (all, id) => all[id] ??= element() });
    scope.byId = (id) => els[id];
    const { applySettings } = pageFunctions(html, ['applySettings'], scope);
    applySettings(true);
    assert.equal(scope.closed, 0);
    assert.match(els.settingsStatus.textContent, /operation in progress/);
    assert.equal(els.settingsStatus.classList.has('error'), true);
    const [event, name, sent, options] = scope.socket.sent[0];
    assert.deepEqual([event, name, sent.host, options], ['set-agent-settings', 'andy', 'h', { start: true }]);

    scope.socket = answering({ success: true });
    applySettings(true);
    assert.equal(scope.closed, 1);
});
