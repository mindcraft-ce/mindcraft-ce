// The settings dialog says what Apply will do before it is pressed: which changes a running bot takes up as it plays,
// and which need a restart, now or later.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageText, pageFunctions } from './helpers/page_script.js';

const html = pageText('index.html');
const spec = JSON.parse(readFileSync(new URL('../src/mindcraft/public/settings_spec.json', import.meta.url), 'utf8'));

const classes = () => { const all = new Set(); return { add: c => all.add(c), remove: c => all.delete(c), contains: c => all.has(c), toggle: (c, on) => (on ? all.add(c) : all.delete(c)) }; };
const element = () => ({ value: '', textContent: '', title: '', hidden: false, disabled: false, dataset: {}, classList: classes() });

/** The dialog open on an agent, with the settings `changed` in its form. */
function dialog({ changed = [], running = true, waiting = [], profile = {} } = {}) {
    const els = new Proxy({}, { get: (all, id) => all[id] ??= element() });
    const sent = [];
    const tags = Object.fromEntries(Object.keys(spec).map(key => [key, element()]));
    const scope = {
        settingsSpec: spec, byId: id => els[id], els, sent, tags,
        settingsAgent: 'andy', originalSettings: { host: 'here', view_only_here: 1, profile: { name: 'andy', modes: { hunting: true } } },
        currentAgents: [{ name: 'andy', in_game: running, socket_connected: running, restart_for: waiting }],
        settingsDialog: { open: true, close() { this.open = false; }, classList: classes() },
        changedSettings: () => changed, whenTags: tags, FIELD_OF: { port: 'host' },
        readForm: () => ({ host: 'there' }), readProfileForm: () => ({ name: 'andy', modes: { hunting: true }, ...profile }),
        socket: { emit: (...args) => sent.push(args) },
        waitingChange: null, built: 0, buildSettingsForm: () => { scope.built++; }, opened: [], openAgentSettings: name => scope.opened.push(name),
        onSettingsInput() {}, refused: [], showRefusal: (...args) => scope.refused.push(args),
        asked: 0, askSetup() { scope.asked++; }, waits: [], setTimeout: fn => scope.waits.push(fn), clearTimeout() {},
    };
    pageFunctions(html, ['settingsAgentOffline', 'drawApply', 'applySettings', 'discardSettings'], scope);
    scope.drawApply();
    return scope;
}
const shown = ({ els }) => [els.applySettingsBtn.textContent, els.applyOnlyBtn.hidden ? null : els.applyOnlyBtn.textContent];

test('Apply says whether it restarts the bot, and a restart can be put off', () => {
    assert.deepEqual(shown(dialog()), ['Apply', null]);
    assert.deepEqual(shown(dialog({ changed: ['max_messages', 'world_memory', 'init_message', 'profile'] })), ['Apply', null]);
    assert.deepEqual(shown(dialog({ changed: ['max_messages', 'host'] })), ['Apply and restart', 'Restart later']);
    assert.deepEqual(shown(dialog({ changed: ['host'], running: false })), ['Apply and start', 'Apply']);
});

test('what needs the restart is named, and marked at its field', () => {
    const page = dialog({ changed: ['max_messages', 'port', 'use_brain_agent'] });
    assert.equal(page.els.settingsWhen.textContent, 'Needs a restart: port, use_brain_agent');
    assert.equal(page.tags.host.classList.contains('changed'), true, 'the port stands beside the host, under its name');
    assert.equal(page.tags.use_brain_agent.classList.contains('changed'), true);
    assert.equal(page.tags.auth.classList.contains('changed'), false);
    assert.equal(dialog({ changed: ['max_messages'] }).els.settingsWhen.textContent, '');
    assert.equal(dialog({ changed: ['port'], running: false }).els.settingsWhen.textContent, '', 'one that is not running has nothing to restart');
});

test('what was put off earlier is said when the dialog opens', () => {
    assert.equal(dialog({ waiting: ['host'] }).els.settingsWhen.textContent, 'Waiting for a restart: host');
});

test('the marks are for a bot that is running', () => {
    assert.equal(dialog().settingsDialog.classList.contains('running'), true);
    assert.equal(dialog({ running: false }).settingsDialog.classList.contains('running'), false);
});

test('Apply sends every setting the agent has, with the form\'s over them, and leaves its modes to the bot', () => {
    const page = dialog({ changed: ['host'] });
    page.applySettings(true);
    const [event, name, settings, options] = page.sent[0];
    assert.deepEqual([event, name, options], ['set-agent-settings', 'andy', { start: true }]);
    assert.deepEqual([settings.host, settings.view_only_here], ['there', 1]);
    assert.deepEqual(settings.profile, { name: 'andy' });
    page.applySettings(false, { restart: false });
    assert.deepEqual(page.sent[1][3], { start: false, restart: false });
});

test('while a change waits for what the bot is doing, the dialog says so', () => {
    const page = dialog({ changed: ['world_memory'] });
    page.applySettings(true);
    assert.equal(page.els.settingsStatus.textContent, 'Applying…');
    page.waits[0]();
    assert.match(page.els.settingsStatus.textContent, /finish what it is doing/);
    page.sent[0].at(-1)({ success: true });
    assert.equal(page.settingsDialog.open, false);
    assert.equal(page.asked, 1, 'what still has to be set up is looked at again');
});

test('Discard calls off a change that waits for the bot, at once', () => {
    const page = dialog({ changed: ['world_memory'] });
    page.applySettings(true);
    page.waits[0]();
    page.discardSettings();
    assert.deepEqual(page.sent[1], ['call-off-agent-settings', 'andy']);
    assert.equal(page.els.settingsStatus.textContent, '');
    assert.equal(page.built, 1, 'the form is as it was');
    page.sent[0].at(-1)({ success: false, error: 'Called off.' });
    assert.deepEqual([page.els.settingsStatus.textContent, page.refused, page.settingsDialog.open], ['', [], true]);
    page.discardSettings();
    assert.equal(page.sent.length, 2, 'nothing waits any more');
});

test('Discard that came too late shows the settings as they are now', () => {
    const page = dialog({ changed: ['world_memory'] });
    page.applySettings(true);
    page.discardSettings();
    page.sent[0].at(-1)({ success: true });
    assert.deepEqual(page.opened, ['andy']);
});

test('Discard in another agent\'s dialog leaves a waiting change alone', () => {
    const page = dialog({ changed: ['world_memory'] });
    page.applySettings(true);
    page.originalSettings = { profile: { name: 'other' } };
    page.discardSettings();
    assert.equal(page.sent.length, 1);
});

test('an answer that comes after the dialog went on to another agent does not touch it', () => {
    const page = dialog({ changed: ['world_memory'] });
    page.applySettings(true);
    page.originalSettings = { profile: { name: 'other' } };
    page.sent[0].at(-1)({ success: true });
    assert.equal(page.settingsDialog.open, true);
    page.applySettings(true);
    page.originalSettings = { profile: { name: 'yet another' } };
    page.sent[1].at(-1)({ success: false, error: 'no such rule' });
    assert.deepEqual(page.refused, [['andy', 'no such rule']]);
});

test('a setting an agent has no use for has no field', () => {
    const made = [];
    const node = () => ({ append() {}, appendChild() {}, add() {}, classList: classes(), addEventListener() {}, style: {} });
    const scope = {
        settingsSpec: spec, settingValue: () => null, Option: class {},
        document: { createElement: tag => { const el = node(); if (tag !== 'div') made.push(el); return el; } },
        whenTag: () => null, whenTags: {}, intoSections() {},
    };
    pageFunctions(html, ['buildForm'], scope).buildForm(node(), {}, 'agent-', null);
    const ids = made.map(el => el.id).filter(Boolean);
    assert.ok(ids.includes('agent-max_messages'));
    for (const key of ['mindserver_port', 'auto_open_ui', 'profiles']) assert.ok(!ids.includes(`agent-${key}`), key);
});

test('a card\'s restart button says what waits for it', () => {
    const button = element();
    const scope = { agentEl: () => button };
    const { drawRestart } = pageFunctions(html, ['drawRestart'], scope);
    drawRestart({ name: 'andy', restart_for: ['host', 'port'] });
    assert.equal(button.title, 'Restart to use the new host, port');
    assert.equal(button.classList.contains('waiting'), true);
    drawRestart({ name: 'andy', restart_for: [] });
    assert.equal(button.title, 'Restart');
    assert.equal(button.classList.contains('waiting'), false);
});
