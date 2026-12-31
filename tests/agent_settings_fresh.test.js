// The page asks for an agent's settings each time it needs them, and keeps no copy: a copy goes stale when a
// session is loaded, when an agent is made again under the same name, and when the MindServer itself changes
// them (a mode the agent switched, a server address it resolved). What a card is drawn with comes in the
// agents' status.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { io as connect } from 'socket.io-client';
import * as sessions from '../src/mindcraft/sessions.js';
import * as mindserver from '../src/mindcraft/mindserver.js';
import { pageText, pageFunctions } from './helpers/page_script.js';

for (const method of ['log', 'warn', 'error']) console[method] = () => {};
const savedToken = process.env.MINDCRAFT_CONTROL_TOKEN;
const savedHost = process.env.MINDCRAFT_BIND_HOST;
delete process.env.MINDCRAFT_CONTROL_TOKEN;
delete process.env.MINDCRAFT_BIND_HOST;

const root = mkdtempSync(path.join(tmpdir(), 'ce-agent-settings-fresh-'));
const bots = path.join(root, 'bots');
const saves = path.join(root, 'sessions');
sessions.setDirs({ bots, sessions: saves });

const server = mindserver.createMindServer(false, 0, {
    bots_dir: bots, sessions_dir: saves, autosave_ms: 60000,
    agent_control: { async destroyAgentAndWait() {}, getAgentProcess() {} },
});
await once(server, 'listening');
const socket = connect(`http://127.0.0.1:${server.address().port}`, { transports: ['websocket'], reconnection: false });
await once(socket, 'connect');

after(async () => {
    socket.close();
    await mindserver.closeMindServer();
    rmSync(root, { recursive: true, force: true });
    if (savedToken === undefined) delete process.env.MINDCRAFT_CONTROL_TOKEN;
    else process.env.MINDCRAFT_CONTROL_TOKEN = savedToken;
    if (savedHost === undefined) delete process.env.MINDCRAFT_BIND_HOST;
    else process.env.MINDCRAFT_BIND_HOST = savedHost;
});

// The status that names the agent: the one sent when the socket connected can still be on its way.
function statusNaming(name) {
    return new Promise(resolve => {
        const heard = agents => {
            if (!agents.some(a => a.name === name)) return;
            socket.off('agents-status', heard);
            resolve([agents]);
        };
        socket.on('agents-status', heard);
    });
}

test('the agents\' status carries what a card is drawn with', async () => {
    const status = statusNaming('viewer');
    mindserver.registerAgent({
        host: '127.0.0.1', port: 25565, minecraft_version: '1.21.8', render_bot_view: true,
        profile: { name: 'viewer' },
    }, 3001, 'token-viewer');
    const [agents] = await status;
    const agent = agents.find(a => a.name === 'viewer');
    assert.equal(agent.minecraft_version, '1.21.8');
    assert.equal(agent.render_bot_view, true);
    assert.equal(agent.host, '127.0.0.1');
    assert.equal(agent.port, 25565);
});

// ---- the page ----
const html = pageText('index.html');

// a socket that answers get-settings with whatever the MindServer has for the agent at that moment
function pageSocket(server_settings) {
    const sent = [];
    return {
        sent,
        emit(event, ...args) {
            sent.push([event, ...args]);
            const callback = args.at(-1);
            const { entered, ...settings } = structuredClone(server_settings[args[0]] ?? {});
            if (event === 'get-settings') callback(server_settings[args[0]] ? { settings, entered } : { error: `Agent '${args[0]}' not found.` });
            if (event === 'get-profile-defaults') callback({ defaults: {} });
        },
    };
}
const el = () => ({ value: '', textContent: '', hidden: false, open: false, checked: false, disabled: false, dataset: {}, classList: { add() {}, remove() {} } });

function settingsDialogPage(server_settings) {
    const els = new Proxy({}, { get: (all, id) => all[id] ??= el() });
    const scope = {
        socket: pageSocket(server_settings),
        settingsSpec: { base_profile: { default: 'survival' } },
        settingsAgent: null, originalSettings: null, profileDefaults: {}, settingsAsked: 0,
        byId: (id) => els[id],
        buildSettingsForm() {}, onSettingsInput() {}, settingsAgentOffline: () => false,
        settingsDialog: { opened: 0, showModal() { this.opened++; } },
        refusals: [],
        showRefusal: (name, error) => scope.refusals.push([name, error]),
    };
    pageFunctions(html, ['askSettings', 'openAgentSettings'], scope);
    return scope;
}

test('the settings dialog starts from the agent\'s settings as they are each time it opens', async () => {
    const server_settings = { andy: { host: 'b.example', port: 1, profile: { name: 'andy', model: 'b-model', modes: { hunting: true } } } };
    const page = settingsDialogPage(server_settings);
    await page.openAgentSettings('andy');
    assert.equal(page.originalSettings.profile.model, 'b-model');

    // another session with an andy of its own was loaded, and the agent switched a mode by itself
    server_settings.andy = { host: 'a.example', port: 2, profile: { name: 'andy', model: 'a-model', modes: { hunting: false } } };
    await page.openAgentSettings('andy');
    assert.equal(page.originalSettings.host, 'a.example');
    assert.equal(page.originalSettings.profile.model, 'a-model');
    assert.deepEqual(page.originalSettings.profile.modes, { hunting: false });
    assert.equal(page.socket.sent.filter(([event]) => event === 'get-settings').length, 2);
    assert.equal(page.settingsDialog.opened, 2);
});

test('settings that can\'t be read keep the dialog closed and say why on the card', async () => {
    const page = settingsDialogPage({});
    await page.openAgentSettings('gone');
    assert.equal(page.settingsDialog.opened, 0);
    assert.deepEqual(page.refusals, [['gone', "Agent 'gone' not found."]]);
});

test('the Save dialog shows the world the save will have, the first agent\'s as it is now, with nothing to edit', async () => {
    const server_settings = { andy: { host: 'a.example', port: 25570, minecraft_version: '1.21.8', auth: 'offline', profile: { name: 'andy' } } };
    const els = new Proxy({}, { get: (all, id) => all[id] ??= { value: '', textContent: '', title: '', classList: { remove() {} }, focus() {} } });
    const scope = {
        socket: pageSocket(server_settings),
        currentAgents: [{ name: 'andy' }],
        sessionState: { name: null },
        byId: (id) => els[id],
        drawSaveWarn() {}, saveDialog: { open: false, showModal() {} }, sessionList: [],
    };
    pageFunctions(html, ['askSettings', 'openSaveDialog'], scope);
    await scope.openSaveDialog();
    assert.match(els.saveWorld.textContent, /a\.example:25570/);
    assert.match(els.saveWorld.textContent, /1\.21\.8/);
    server_settings.andy.host = 'b.example';
    await scope.openSaveDialog();
    assert.match(els.saveWorld.textContent, /b\.example:25570/);
    // it is saved as it was set, so that is what the dialog says, not the server found this time
    server_settings.andy.port = 51234;
    server_settings.andy.entered = { host: 'b.example', port: -1, minecraft_version: 'auto' };
    await scope.openSaveDialog();
    assert.equal(els.saveWorld.textContent, 'b.example, port searched for · auto · offline');

    // the session's world is worked out from the agents on every save, so the dialog offers no world to type
    const dialog = html.slice(html.indexOf('<dialog id="saveDialog"'), html.indexOf('</dialog>', html.indexOf('<dialog id="saveDialog"')));
    assert.doesNotMatch(dialog, /<input[^>]*id="save(Host|Port|Version)"/);
    assert.doesNotMatch(dialog, /<select[^>]*id="saveAuth"/);
});

test('a save sends no world of its own', () => {
    const sent = [];
    const els = new Proxy({}, { get: (all, id) => all[id] ??= { value: '', textContent: '', disabled: false, classList: { add() {}, remove() {} } } });
    els.saveName.value = 'run';
    els.saveGo.textContent = 'Save';
    const scope = { byId: (id) => els[id], socket: { emit: (...args) => sent.push(args) }, saveDialog: { close() {} }, sessionList: [], drawSaveWarn() {} };
    pageFunctions(html, ['saveSession'], scope).saveSession();
    assert.equal(sent[0][0], 'save-session');
    assert.deepEqual(sent[0][1], { name: 'run', overwrite: false });
});

test('each agents-status is drawn at once, in the order it came, with nothing asked of the MindServer', () => {
    const drawn = [];
    const socket = pageSocket({});
    const scope = { socket, renderAgents: (agents) => drawn.push(agents.map(a => a.name)), drawSession() {} };
    const { onAgentsStatus } = pageFunctions(html, ['onAgentsStatus'], scope);
    onAgentsStatus([{ name: 'new_one' }, { name: 'old_one' }]);
    onAgentsStatus([{ name: 'old_one' }]);
    assert.deepEqual(drawn, [['new_one', 'old_one'], ['old_one']]);
    assert.equal(socket.sent.length, 0);
});

test('a card\'s icons and view come from the agents\' status', () => {
    const scope = { currentAgents: [{ name: 'andy', minecraft_version: '1.21.4', render_bot_view: true, in_game: true, viewerPort: 3000 }] };
    const { iconUrls, viewerPortOf } = pageFunctions(html, ['iconUrls', 'viewerPortOf'], scope);
    assert.match(iconUrls('stone', 'andy')[0], /\/1\.21\.4\//);
    assert.equal(viewerPortOf(scope.currentAgents[0]), 3000);
    assert.equal(viewerPortOf({ ...scope.currentAgents[0], render_bot_view: false }), null);
    assert.doesNotMatch(html, /\bagentSettings\b(?!Form)/, 'the page keeps no copy of agents\' settings');
});
