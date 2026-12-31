import { Server } from 'socket.io';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import * as mindcraft from './mindcraft.js';
import { readFileSync, existsSync, copyFileSync, renameSync, rmSync } from 'fs';
import {
    isAllowedRequest,
    isAuthorizedControlRequest,
    resolveControlToken,
    resolveMindServerBindHost,
} from './security.js';
import rootSettings from '../../settings.js';
import {
    startFirehose,
    resumeFirehose,
    firehoseInfo,
    logEvent,
    firehosePage,
    savedFirehosePage,
    closeFirehose,
} from './firehose.js';
import * as sessions from './sessions.js';
import { answerOf, changedSettings, settingsForNow } from './settings_change.js';
import { historyPage, historyLength } from './bot_history.js';
import { BotLog, endOf } from './bot_logs.js';
import { checkSetup } from './setup_check.js';
import { tryModels } from './try_models.js';
import { knownSecrets, scrubber, withoutSecretFields } from '../utils/secrets.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const CONTROL_ROOM = 'mindcraft:control';
const AGENT_ROOM = 'mindcraft:agents';
const CONTROL_COOKIE = 'mindcraft_control';

let io;
let server;
let bind_host = null;
const agent_connections = Object.create(null);
const agent_listeners = new Set();

const settings_spec = JSON.parse(readFileSync(path.join(__dirname, 'public/settings_spec.json'), 'utf8'));

// What bots have sent each other: kept for compatibility with saved sessions. CE keeps the conversation system;
// messageBot is not adopted.
const bot_messages = Object.create(null);

// The session: the agents and all they have on disk, saved under a name (see sessions.js). `name` is the save the
// work in progress belongs to, null until it is saved or one is loaded. `world` is the one it was last saved or
// loaded with, kept for a save of a session that has no agents to work it out from. `autosave_error` is
// the error message of the last save the MindServer made by itself, when it failed, and null once one succeeds.
const session = { name: null, saved: null, world: null, autosave: false, autosave_error: null, busy: false, loading: false };
const WAKE_MESSAGE = 'Your session was loaded from a save. Carry on from where you left off.';
const LOADED_NOTE = 'Your session was loaded from a save. Time has passed since your last turn, and the world may have changed.';
let autosave_ms = 30000;
// How long a command run from the page may take before the page is told the agent did not answer. Actions stop
// themselves after code_timeout_mins (10 by default), so this is longer than any action that ends on its own.
const RUN_COMMAND_MS = 15 * 60000;
let run_command_ms = RUN_COMMAND_MS;
let autosave_timer = null;
// What creates, starts, stops and destroys agent processes: mindcraft.js, or a stand-in a test passes to
// createMindServer. Every handler goes through it: createAgent, destroyAgentAndWait, startAgent, stopAgent,
// setRestartMessage and getAgentProcess.
let agent_control = mindcraft;
let restore_session = sessions.restoreSession; // a test can inject a restore failure here
let check_setup = checkSetup, try_models = tryModels; // a test has stand-ins that ask nobody
let testing_models = false;
const pending_agent_ops = new Set(); // names with an in-flight create/destroy
const sessionStatus = () => ({
    name: session.name, saved: session.saved, autosave: session.autosave, autosave_error: session.autosave_error, busy: session.busy,
});

const BASE_PROFILES = ['survival', 'assistant', 'creative', 'god_mode'];

/**
 * What a profile gets for the keys it leaves out: the base profile named in settings.base_profile, with
 * _default.json filling in what the base profile leaves out, and the XML prompt overrides CE's Prompter applies
 * for the agent's prompt layout (native tools or legacy XML).
 */
export function profileDefaults(base_profile, profile_options = null) {
    const defaults_dir = path.join(__dirname, '../../profiles/defaults');
    const default_profile = JSON.parse(readFileSync(path.join(defaults_dir, '_default.json'), 'utf8'));
    const base_name = BASE_PROFILES.find(name => String(base_profile ?? '').includes(name));
    if (!base_name) throw new Error(`Unknown base profile "${base_profile}". Expected one of: ${BASE_PROFILES.join(', ')}.`);
    const base = JSON.parse(readFileSync(path.join(defaults_dir, `${base_name}.json`), 'utf8'));

    const options = profile_options && typeof profile_options === 'object' ? profile_options : {};
    const use_tools = options.use_function_calling ?? rootSettings.use_function_calling ?? true;
    const format = options.prompt_format ?? rootSettings.prompt_format ?? 'auto';
    const use_brain = options.use_brain_agent ?? rootSettings.use_brain_agent ?? false;
    // mirror Prompter: explicit xml format or the legacy use_xml_prompts flag (profile overrides settings)
    const xml = format === 'xml' || (options.use_xml_prompts ?? rootSettings.use_xml_prompts ?? false);
    const promptType = use_tools ? 'tools' : 'commands';
    // with LF line ends, as a textarea gives them: the page tells a default prompt from an edited one by comparing
    // the two, and a checkout can have the files with CRLF
    const prompt = (folder, key) => readFileSync(path.join(defaults_dir, folder, `${key}.xml`), 'utf8').replace(/\r\n/g, '\n');
    const overrides = {};
    if (xml || use_tools) {
        for (const key of ['conversing', 'coding', 'saving_memory', 'bot_responder', 'image_analysis'])
            overrides[key] = prompt(promptType, key);
    }
    if (use_brain) {
        for (const key of ['brain_agent', 'rp_agent', 'task_agent', 'executor_agent', 'code_agent'])
            overrides[key] = prompt('tools', key);
    }
    return { ...default_profile, ...base, ...overrides };
}

/** profileDefaults for a bot's settings, or nothing for a base profile that doesn't exist. */
function defaultsFor(settings) {
    try { return profileDefaults(settings.base_profile ?? rootSettings.base_profile, settings.profile); } catch { return {}; }
}

// The check that is running, and the one after it, for whoever asks meanwhile: the settings may have changed since the
// first began.
let checking_setup = null, checking_next = null;
/** What keeps each bot from playing as its settings say (setup_check.js), each problem with its bot as `agent`. */
export function setupProblems() {
    if (checking_setup) {
        checking_next ??= checking_setup.catch(() => {}).then(() => { checking_next = null; return setupProblems(); });
        return checking_next;
    }
    checking_setup = Promise.all(Object.entries(agent_connections).map(async ([agent, conn]) =>
        (await check_setup(conn.in_use, { defaults: defaultsFor(conn.settings), inGame: conn.in_game })).map(problem => ({ agent, ...problem }))))
        .then(found => found.flat()).finally(() => { checking_setup = null; });
    return checking_setup;
}

// Every key and password the agents' settings have had while this MindServer runs. A bot's output.log goes further back
// than its settings do, so one that was replaced must stay hidden.
const seen_secrets = new Set();
function learnSecrets(settings) {
    for (const secret of knownSecrets(rootSettings, settings)) seen_secrets.add(secret);
}

function emitToControl(event, ...args) {
    if (io) io.to(CONTROL_ROOM).emit(event, ...args);
}

/**
 * Saves all the agents as the session of this name. The session's world is worked out from the agents' settings
 * on every save, the first agent's server, so that it follows their settings as they are edited. A `world` given
 * with a save from the page is put over it for that save. A server that is searched for (a port of -1) is saved as that,
 * not as the one found: a world opened to the LAN has another port each time.
 */
function saveSessionNow(name, world = null) {
    if (pending_agent_ops.size > 0) throw new Error('An agent operation is in progress.');
    // connected: not stopped by hand. Not whether it is in the game this moment, which a restart or the MindServer
    // closing would get wrong
    const agents = Object.keys(agent_connections).map(agent => ({
        name: agent,
        settings: agent_connections[agent].settings,
        connected: !agent_connections[agent].stopped,
    }));
    world = { ...(agents.length ? sessions.cleanWorld(agents[0].settings) : session.world), ...sessions.cleanWorld(world) };
    const firehose = firehoseInfo();
    // a session that was not the one in use autosaves from here on, unless it was saved with autosave off
    const taken_up = name !== session.name;
    const autosave = taken_up ? savedAutosave(name) : session.autosave;
    const saved = sessions.saveSession({
        name, agents, world, conversations: bot_messages,
        firehose: { file: firehose.file, id: firehose.id }, meta: { autosave },
    });
    Object.assign(session, { name, saved: saved.saved, world, autosave_error: null });
    if (taken_up) runAutosave(autosave);
    emitToControl('session-status', sessionStatus());
    return saved;
}

/** Whether a session autosaves: as it was last saved, and on for one that does not say or is not there yet. */
function savedAutosave(name) {
    try { return sessions.readSession(name, false)?.autosave ?? true; } catch { return true; }
}

/**
 * Sets aside what a load replaces, so that a failed load can put it back: the working folders of the session's
 * agents (`names`), and of the running agents the load ends that are not in the session (`ended`), whose memory
 * would otherwise come back to a new agent of the same name, as after an end with remove. Each is moved aside
 * whole by a rename (see sessions.setAsideAgents), which costs the same however big it is and needs no room.
 * The firehose is copied, beside it. Fills in `backup` as it goes: a step that throws leaves in it all that was
 * done before.
 */
function backupWorkingState(backup, names, ended = []) {
    const info = firehoseInfo();
    backup.firehose = { file: info.file, id: info.id, copy: null };
    if (info.file && existsSync(info.file)) {
        const copy = `${info.file}.before-load`;
        copyFileSync(info.file, copy);
        backup.firehose.copy = copy;
    }
    sessions.setAsideAgents(names, 'replaced', backup.set_aside);
    sessions.setAsideAgents(ended.filter(name => !names.includes(name)), 'removed', backup.set_aside);
}

/** Puts back what backupWorkingState set aside, after a failed load. */
function restoreWorkingState(backup) {
    const attempt = (what, step) => {
        try { step(); } catch (err) { console.error(`Could not put back ${what}: ${err.message}`); }
    };
    // the folders the load wrote are copies of the save, which still has them
    for (const name of backup.restored) {
        attempt(`the folder of ${name}`, () => rmSync(path.join(sessions.dirs.bots, name), { recursive: true, force: true }));
    }
    for (const { name, aside } of backup.set_aside) {
        attempt(`the folder of ${name} (it is in ${aside})`, () => renameSync(aside, path.join(sessions.dirs.bots, name)));
    }
    if (backup.firehose_replaced && backup.firehose?.file) {
        attempt('the firehose', () => {
            if (backup.firehose.copy) resumeFirehose(backup.firehose.file, backup.firehose.copy, backup.firehose.id);
            else startFirehose(backup.firehose.file);
        });
        emitToControl('firehose-reset');
    }
}

/**
 * Loads a session in place of the agents there are: they are stopped, the saved folders, firehose and conversations
 * take the place of the working ones, and the session's agents are started from their saved settings and memory.
 * `world` overrides where they connect. With `copy` the session is first copied under a new name, and that copy
 * is the one loaded and saved to from then on. An agent that was stopped when the session was saved comes back
 * stopped: on the page, with no process until it is connected there. `note` is the user's own words to the bots
 * that start, read with their next prompt after the note that they were loaded. With `wake` the others are prompted
 * to carry on once they are in the game, and without it they wait to be spoken to.
 */
async function loadSessionNow(name, world = {}, copy = false, wake = false, note = '') {
    note = String(note ?? '').trim().slice(0, 2000);
    const loaded_note = note ? `${LOADED_NOTE}
Note from the user: ${note}` : LOADED_NOTE;
    // Validate the session fully before anything running is touched.
    let target = sessions.validateSession(name);
    const loaded = copy ? sessions.copySession(name, sessions.nextCopyName(name)) : name;
    // a copy made for this load is only kept if the load succeeds
    const dropCopy = () => {
        if (!copy) return;
        try { sessions.removeSession(loaded); }
        catch (err) { console.error(`Could not remove the copy ${loaded}: ${err.message}`); }
    };
    if (copy) {
        try { target = sessions.validateSession(loaded); }
        catch (error) { dropCopy(); throw error; }
    }
    const clone = (value) => {
        try { return JSON.parse(JSON.stringify(value)); } catch { return value; }
    };
    // what a failed load puts back (see backupWorkingState): `restored` names the folders the load wrote
    const backup = { set_aside: [], restored: [], firehose: null, firehose_replaced: false };
    const previous = {
        backup,
        name: session.name,
        saved: session.saved,
        world: session.world,
        autosave: session.autosave,
        autosave_error: session.autosave_error,
        agents: Object.keys(agent_connections).map(agent => ({
            name: agent,
            settings: clone(agent_connections[agent].settings),
            stopped: !!agent_connections[agent].stopped,
        })),
        bot_messages: clone(bot_messages),
    };
    // Stop the old autosave timer before destroying agents: a tick while they are gone would save an empty
    // session over the old save and delete its bot folders.
    runAutosave(false);
    session.loading = true;
    try {
        // the agents are stopped first, so that what they write as they exit is in what is set aside
        const ended = Object.keys(agent_connections);
        await Promise.all(ended.map(agent => agent_control.destroyAgentAndWait(agent)));
        for (const agent of ended) delete agent_connections[agent];
        const names = target.agents.map(agent => agent.name);
        backupWorkingState(backup, names, ended);
        backup.restored = names;
        const restored = restore_session(loaded);
        for (const group of Object.keys(bot_messages)) delete bot_messages[group];
        Object.assign(bot_messages, restored.conversations);
        backup.firehose_replaced = true;
        resumeFirehose(firehoseInfo().file, sessions.sessionFirehose(loaded), restored.session.firehose_id);
        emitToControl('firehose-reset');
        // each agent connects where its own saved settings say, unless the load names a world for them all
        const where = sessions.cleanWorld(world);
        Object.assign(session, { name: loaded, saved: restored.session.saved, autosave_error: null, world: { ...sessions.cleanWorld(restored.session.world), ...where } });
        runAutosave(restored.session.autosave ?? true); // on, unless the session was saved with it off
        const failed = [];
        for (const agent of restored.session.agents) {
            if (!sessions.validAgentName(agent?.name)) {
                failed.push(`${String(agent?.name ?? '?')}: invalid agent name`);
                continue;
            }
            // from the settings it was saved with, not from its profile file: what was changed on the page is in them
            // and with its memory, but without a prompt: it comes back as it was and waits to be spoken to. (One that
            // was following a goal of its own takes it up again.) That it was loaded is in its recent behaviors log,
            // which it reads with its next prompt. A restart after this prompts it as any restart does. Its settings
            // say it loads its memory, as it is created to: they are what the page shows and sends back when they
            // are edited, and what a stopped agent's first start then goes by
            const settings = { ...agent.settings, ...where, load_memory: true };
            if (!settings.profile || typeof settings.profile !== 'object' || Array.isArray(settings.profile)
                || !sessions.validAgentName(settings.profile.name) || settings.profile.name !== agent.name) {
                failed.push(`${agent.name}: invalid settings`);
                continue;
            }
            const connected = agent.connected ?? true;
            const result = await agent_control.createAgent(settings, {
                load_memory: true,
                init_message: wake && connected ? WAKE_MESSAGE : null,
                note: loaded_note,
                start: connected,
            });
            if (!result?.success) {
                failed.push(`${agent.name}: ${result?.error ?? 'did not start'}`);
                delete agent_connections[agent.name];
            } else if (!connected && agent_connections[agent.name]) {
                agent_connections[agent.name].stopped = true;
            }
        }
        // A partial restore would leave agents missing from the live set, so the next save would delete
        // their saved folders and the old session would already be gone. Roll the whole load back instead.
        if (failed.length > 0) throw new Error(`Could not restore agents: ${failed.join('; ')}`);
        agentsStatusUpdate();
        emitToControl('session-status', sessionStatus());
        // the folders that were replaced stay set aside: the page can say where they went
        return { name: loaded, failed, set_aside: backup.set_aside.map(entry => path.basename(entry.aside)) };
    } catch (error) {
        await restorePreviousSession(previous);
        dropCopy();
        throw error;
    } finally {
        session.loading = false;
        if (backup.firehose?.copy) rmSync(backup.firehose.copy, { force: true });
    }
}

/** Best-effort rollback after a failed load: bring back the previous session state, timer and agents. */
async function restorePreviousSession(previous) {
    try {
        await Promise.all(Object.keys(agent_connections).map(async agent => {
            delete agent_connections[agent];
            try { await agent_control.destroyAgentAndWait(agent); } catch { /* already gone */ }
        }));
    } catch { /* keep going with the rollback */ }
    for (const agent of Object.keys(agent_connections)) delete agent_connections[agent];
    Object.assign(session, { name: previous.name, saved: previous.saved, world: previous.world, autosave_error: previous.autosave_error });
    runAutosave(false);
    restoreWorkingState(previous.backup);
    for (const group of Object.keys(bot_messages)) delete bot_messages[group];
    Object.assign(bot_messages, previous.bot_messages || {});
    let restore_failed = false;
    for (const agent of previous.agents) {
        try {
            // with its memory, which its settings say as they do for a loaded agent
            const result = await agent_control.createAgent({ ...agent.settings, load_memory: true }, {
                load_memory: true,
                init_message: null,
                note: null,
                start: !agent.stopped,
            });
            if (!result?.success) {
                restore_failed = true;
                delete agent_connections[agent.name];
            } else if (agent.stopped && agent_connections[agent.name]) {
                agent_connections[agent.name].stopped = true;
            }
        } catch { restore_failed = true; /* best effort */ }
    }
    // If the rollback could not bring every previous agent back, leave autosave off rather than let a save
    // delete the saved folders of those that are missing.
    runAutosave(!!previous.autosave && !!previous.name && !restore_failed);
    agentsStatusUpdate();
    emitToControl('session-status', sessionStatus());
}

/**
 * Ends the session: what is running is no longer tied to a save, and autosave goes off. With `save` it is saved a
 * last time first. With `remove` every agent is then stopped and taken off the page, their working folders are
 * set aside (bots/<agent>.removed-<time>), and the firehose and the conversations start again, so that what comes
 * next begins with nothing. Without it the agents carry on as they are, in the working folder, as an unsaved
 * session. Returns {ended, saved, removed, set_aside}: set_aside names the folders that were set aside.
 */
async function endSessionNow(save = true, remove = false) {
    const ended = session.name;
    if (!ended) throw new Error('There is no session to end.');
    if (save) saveSessionNow(ended);
    runAutosave(false); // stopped, not switched off: the session keeps the choice it was saved with
    const set_aside = [];
    if (remove) {
        const removed = Object.keys(agent_connections);
        await Promise.all(removed.map(agent => agent_control.destroyAgentAndWait(agent)));
        for (const agent of removed) delete agent_connections[agent];
        for (const agent of removed) {
            // one folder that can't be moved does not keep the session from ending
            try { set_aside.push(...sessions.setAsideAgents([agent], 'removed').map(entry => path.basename(entry.aside))); }
            catch (err) { console.error(`Could not set aside the folder of ${agent}: ${err.message}`); }
        }
        for (const group of Object.keys(bot_messages)) delete bot_messages[group];
        startFirehose(firehoseInfo().file);
        emitToControl('firehose-reset');
        agentsStatusUpdate();
    }
    Object.assign(session, { name: null, saved: null, world: null, autosave_error: null });
    emitToControl('session-status', sessionStatus());
    return { ended, saved: !!save, removed: !!remove, set_aside };
}

/**
 * Switches autosave for the session in use, which keeps the choice: it is on for every session until it is
 * switched off for that one, and a session saved with it off loads with it off.
 */
function setAutosave(on) {
    runAutosave(on);
    if (!session.name || session.busy || session.loading || pending_agent_ops.size > 0) return;
    try { saveSessionNow(session.name); }
    catch (err) { autosaveFailed(err); }
}

/** Notes a save the MindServer made by itself that failed, for the page to show: nothing else would hear of it. */
function autosaveFailed(err) {
    console.error(`Autosave of ${session.name} failed: ${err.message}`);
    session.autosave_error = String(err?.message || err) || 'Autosave failed.';
    emitToControl('session-status', sessionStatus());
}

/** While autosave is on, the session is saved over itself every half minute. This starts and stops that. */
function runAutosave(on) {
    session.autosave = !!on && !!session.name;
    clearInterval(autosave_timer);
    autosave_timer = null;
    if (session.autosave) {
        autosave_timer = setInterval(() => {
            // Skip while a load/rollback or an agent create/destroy is in progress: saving a changing live set
            // could drop saved agents. An intentionally empty session (last agent destroyed) still saves.
            if (session.busy || session.loading || pending_agent_ops.size > 0 || !session.name) return;
            try { saveSessionNow(session.name); }
            catch (err) { autosaveFailed(err); }
        }, autosave_ms);
        autosave_timer.unref?.();
    }
    emitToControl('session-status', sessionStatus());
}

class AgentConnection {
    constructor(settings, viewer_port, process_token, server = null) {
        this.socket = null;
        // as they were set: a port of -1 and a version of "auto" stay that
        this.settings = settings;
        // what its process started with, or null before the first has: the `settings` as they were set, and the `server`
        // found for them. A change that waits for a restart leaves it as it is
        this.running = null;
        // settings its process has been handed and has not taken up yet, or null
        this.changing = null;
        // the host, port and version found for them when the server was last looked for, or null (setAgentServer)
        this.server = server;
        this.in_game = false;
        this.full_state = null;
        this.viewer_port = viewer_port;
        this.process_token = process_token;
        this.view_pending = false;
        // whether the page shows what it sees. starts as the setting says, and the page can switch it without a restart
        this.view_on = !!settings.render_bot_view;
        this.stopped = false;
        // whether the optional prismarine-viewer actually started for this agent (null until it reports)
        this.viewer_available = null;
        this.viewer_error = null;
        this.log = new BotLog(); // what it does, line by line (bot_logs.js)
        learnSecrets(settings);
    }
    setSettings(settings) {
        learnSecrets(settings);
        this.settings = settings;
        this.server = null;
        this.view_on = !!settings.render_bot_view;
    }
    /**
     * Keeps settings changed while the agent runs. The server it plays on stays the one found for it, unless they name
     * another, which is looked for before its next start. Its modes stay, which it may have switched meanwhile, and so does
     * whether the page shows its view, unless that is what changed.
     */
    keepSettings(settings, changed) {
        const { view_on, settings: { profile } } = this;
        const { settings: started, server } = this.running ?? this;
        if (profile?.modes && !changed.live.includes('modes')) settings = { ...settings, profile: { ...settings.profile, modes: profile.modes } };
        this.setSettings(settings);
        const { restart } = changedSettings(settings_spec, started, settings);
        if (!['host', 'port', 'minecraft_version'].some(key => restart.includes(key))) this.server = server;
        if (!changed.live.includes('render_bot_view')) this.view_on = view_on;
    }
    /** The names of the settings that wait for a restart: its process runs with others. */
    get restart_for() {
        return this.socket && this.running ? changedSettings(settings_spec, this.running.settings, this.settings).restart : [];
    }
    /** The settings asked for last: those its process is taking up now, or the ones it has. */
    get latest() {
        return this.changing ?? this.settings;
    }
    /** The settings of the server the agent plays on, or will. */
    get playing() {
        return this.socket && this.running ? { ...this.running.settings, ...this.running.server } : this.in_use;
    }
    /** The settings as the bot has them: with the server they were found to mean. */
    get in_use() {
        return { ...this.settings, ...this.server };
    }
}

function parseCookies(header) {
    const cookies = {};
    for (const part of String(header || '').split(';')) {
        const index = part.indexOf('=');
        if (index === -1) continue;
        const key = part.slice(0, index).trim();
        const value = part.slice(index + 1).trim();
        if (!key) continue;
        try {
            cookies[key] = decodeURIComponent(value);
        } catch {
            cookies[key] = value;
        }
    }
    return cookies;
}

function providedControlToken(socket) {
    return socket.handshake.auth?.controlToken
        ?? parseCookies(socket.handshake.headers?.cookie)[CONTROL_COOKIE]
        ?? null;
}

export function sanitizeDisplayText(value) {
    return String(value ?? '').replaceAll('<', '＜');
}

/** The settings the MindServer holds for an agent, as they were set (the object itself), or null for one it doesn't have. */
export function getAgentSettings(agentName) {
    if (typeof agentName !== 'string' || !Object.hasOwn(agent_connections, agentName)) return null;
    return agent_connections[agentName].settings ?? null;
}

/** The host, port and version found for these settings of an agent. Settings changed since are looked up again by their own start. */
export function setAgentServer(agentName, settings, server) {
    if (getAgentSettings(agentName) !== settings) return;
    agent_connections[agentName].server = server;
    agentsStatusUpdate();
}

/** Whether an agent's settings name a server nobody has looked for yet, as after a change that waits for a restart. */
export function serverIsUnknown(agentName) {
    return getAgentSettings(agentName) !== null && agent_connections[agentName].server === null;
}

export function registerAgent(settings, viewer_port, process_token, server = null) {
    const name = settings?.profile?.name;
    if (!sessions.validAgentName(name)) throw new Error(`Invalid agent name: ${String(name ?? '')}`);
    const agentConnection = new AgentConnection(settings, viewer_port, process_token, server);
    clearAgentWatchdog(name);
    agent_connections[name] = agentConnection;
    if (io) {
        try { agentsStatusUpdate(); } catch { /* a closing server */ }
    }
    return agentConnection;
}

/**
 * Marks an agent as out of the game when its process has exited. `process_token` is that process's: an agent
 * created again under the same name has a new one, and the late exit of the old process leaves it alone.
 */
export function logoutAgent(agentName, process_token) {
    if (typeof agentName !== 'string' || !Object.hasOwn(agent_connections, agentName)) return;
    if (agent_connections[agentName].process_token !== process_token) return;
    clearAgentWatchdog(agentName);
    if (agent_connections[agentName]) {
        agent_connections[agentName].in_game = false;
        agentsStatusUpdate();
    }
}

// The watchdog on agents that aren't connected. An agent whose event loop is blocked can't answer the
// MindServer, so its socket drops, or is never made if it hangs while starting, but its process never
// exits and nothing restarts it. The watch starts when the process is started and when its socket drops.
// If the agent hasn't connected when its watchdog fires, its process is killed, and the agent process's
// restart policy starts it again. MINDCRAFT_AGENT_WATCHDOG_MS sets how long it waits.
const DEFAULT_AGENT_WATCHDOG_MS = 60000;
const agent_watchdogs = new Map(); // agent name -> timer

function agentWatchdogMs() {
    const ms = Number(globalThis.process.env.MINDCRAFT_AGENT_WATCHDOG_MS);
    return Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_AGENT_WATCHDOG_MS;
}

export function clearAgentWatchdog(agentName) {
    clearTimeout(agent_watchdogs.get(agentName));
    agent_watchdogs.delete(agentName);
}

/**
 * Starts the watchdog on an agent that isn't connected: its process was just started, or its connection
 * dropped. When it fires, the agent's process is killed unless the agent has connected, been removed or
 * registered again, has a new process, has exited, or is being stopped.
 * @param {string} agentName
 * @param {{delayMs?: number, processOf?: (name: string) => object, agentProcess?: object}} [options] - how
 *     long to wait, where an agent's AgentProcess is found, and the AgentProcess watched (by default the
 *     one found now; one being started isn't found until its start returns)
 */
export function startAgentWatchdog(agentName, { delayMs = agentWatchdogMs(), processOf = name => agent_control.getAgentProcess(name), agentProcess = processOf(agentName) } = {}) {
    clearAgentWatchdog(agentName);
    const connection = agent_connections[agentName];
    const child = agentProcess?.process;
    if (!connection || !child) return;
    const timer = setTimeout(() => {
        if (agent_watchdogs.get(agentName) !== timer) return;
        agent_watchdogs.delete(agentName);
        if (agent_connections[agentName] !== connection || connection.socket) return;
        const current = processOf(agentName);
        if (current !== agentProcess || current.process !== child || current.stopping) return;
        if (child.killed || child.exitCode !== null || child.signalCode !== null) return;
        console.warn(`Agent ${agentName} has been unreachable for ${Math.round(delayMs / 1000)} s and seems hung. Killing its process so that it restarts.`);
        try { child.kill('SIGKILL'); }
        catch (error) { console.error(`Could not kill the process of agent ${agentName}:`, error); }
    }, delayMs);
    timer.unref?.();
    agent_watchdogs.set(agentName, timer);
}

function isAgentSocketAuthorized(socket, agentName) {
    // the name comes from the client: anything but a string could throw when it is used as a key
    if (typeof agentName !== 'string' || !Object.hasOwn(agent_connections, agentName)) return false;
    const connection = agent_connections[agentName];
    if (!connection?.process_token) return false;
    return isAuthorizedControlRequest(socket.handshake.auth?.agentToken, connection.process_token);
}

export function createMindServer(host_public = false, port = 8080, options = {}) {
    const controlToken = resolveControlToken(host_public);
    const host = bind_host = resolveMindServerBindHost(host_public);
    const app = express();
    server = http.createServer(app);
    // Asked of each socket before it connects, whether by WebSocket or by polling. Without a token, everyone who
    // gets in may control the agents.
    const refused = new Set();
    io = new Server(server, { allowRequest: (req, callback) => {
        const { host: asked, origin } = req.headers;
        const allowed = isAllowedRequest(req.headers, { loopbackOnly: !controlToken });
        const from = JSON.stringify([origin, asked]).slice(0, 300);
        // logged once for each address, up to a number of them: a page can make up as many as it likes
        if (!allowed && !refused.has(from) && refused.size < 20) {
            refused.add(from);
            console.warn(`MindServer refused a connection (page and address asked for: ${from}). If it was your own, see "Addresses it answers to" in docs/running.md.`);
        }
        callback(allowed ? null : 'Not a page of this MindServer.', allowed);
    } });
    sessions.setDirs({ bots: options.bots_dir, sessions: options.sessions_dir });
    agent_control = options.agent_control ?? mindcraft;
    restore_session = options.restoreSession ?? sessions.restoreSession;
    check_setup = options.checkSetup ?? checkSetup;
    try_models = options.tryModels ?? tryModels;
    autosave_ms = options.autosave_ms ?? 30000;
    run_command_ms = options.run_command_ms ?? RUN_COMMAND_MS;
    // a MindServer on another port than the usual one keeps a firehose file of its own
    startFirehose(path.join(sessions.dirs.bots, port === 8080 ? 'firehose.jsonl' : `firehose_${port}.jsonl`));

    let shutdownRequested = false;
    const shutdown = () => {
        if (shutdownRequested) return;
        shutdownRequested = true;
        console.log('Shutting down');
        for (const agentName in agent_connections) agent_control.stopAgent(agentName);
        setTimeout(() => {
            console.log('Exiting MindServer');
            globalThis.process.exit(0);
        }, 2000);
    };

    const setControlCookie = (req, res) => {
        const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
        const attributes = [
            `${CONTROL_COOKIE}=${encodeURIComponent(controlToken)}`,
            'HttpOnly',
            'SameSite=Strict',
            'Path=/',
        ];
        if (secure) attributes.push('Secure');
        res.setHeader('Set-Cookie', attributes.join('; '));
    };

    app.get('/', (req, res, next) => {
        const queryToken = typeof req.query?.token === 'string' ? req.query.token : null;
        if (!queryToken) {
            next();
            return;
        }
        if (!controlToken || !isAuthorizedControlRequest(queryToken, controlToken)) {
            res.status(401).send('Invalid MindServer control token.');
            return;
        }
        setControlCookie(req, res);
        res.redirect(302, '/');
    });

    // New pages and routes (records pages, HUD sprites) require the control token: the query token sets the
    // same cookie the root page sets, and a tokenless loopback server stays open as it always was.
    const controlHttpGate = (req, res, next) => {
        const queryToken = typeof req.query?.token === 'string' ? req.query.token : null;
        if (queryToken) {
            if (!controlToken || !isAuthorizedControlRequest(queryToken, controlToken)) {
                res.status(401).send('Invalid MindServer control token.');
                return;
            }
            setControlCookie(req, res);
            const url = new URL(req.originalUrl, 'http://localhost');
            url.searchParams.delete('token');
            res.redirect(302, url.pathname + url.search);
            return;
        }
        if (!controlToken) {
            if (!host_public) {
                next();
                return;
            }
            res.status(401).send('Unauthorized MindServer control request.');
            return;
        }
        const cookie = parseCookies(req.headers.cookie)[CONTROL_COOKIE];
        if (!isAuthorizedControlRequest(cookie, controlToken)) {
            res.status(401).send('Unauthorized MindServer control request.');
            return;
        }
        next();
    };

    // express's route matching leaves paths encoded while serve-static decodes them: gate the decoded,
    // normalized pathname before static serving so %2E, %2F and // variants cannot skip the gate.
    const PROTECTED_PAGES = new Set(['/history.html', '/firehose.html']);
    const normalizeHttpPath = (raw) => {
        let current = String(raw || '/');
        for (let i = 0; i < 3; i++) {
            let decoded;
            try { decoded = decodeURIComponent(current); }
            catch { return null; }
            if (decoded === current) break;
            current = decoded;
        }
        // Windows treats backslashes as separators, and strips trailing dots/spaces and
        // alternate-data-stream suffixes from filenames; normalize those before matching.
        current = current.replace(/\\/g, '/');
        current = path.posix.normalize(current.startsWith('/') ? current : `/${current}`);
        current = current.replace(/^\/+/, '/');
        current = current.split('/').map(segment =>
            segment.replace(/:.*$/, '').replace(/[. ]+$/, '')
        ).join('/');
        if (!current.startsWith('/')) current = `/${current}`;
        return current.toLowerCase();
    };
    app.use((req, res, next) => {
        const normalized = normalizeHttpPath(req.path);
        if (normalized === null) {
            res.status(400).send('Invalid request path.');
            return;
        }
        if (PROTECTED_PAGES.has(normalized)) {
            controlHttpGate(req, res, next);
            return;
        }
        next();
    });

    app.use(express.static(path.join(__dirname, 'public')));

    app.get('/assets/item/:agent/:name.png', controlHttpGate, async (req, res) => {
        try {
            const agentName = req.params.agent;
            const rawName = req.params.name;
            const itemName = String(rawName).toLowerCase();
            const unsafeKey = /^(?:__proto__|constructor|prototype)$/.test(itemName);
            if (!sessions.validAgentName(agentName) || !/^[a-z0-9_]+$/.test(itemName) || unsafeKey) {
                res.status(400).end();
                return;
            }
            const conn = Object.hasOwn(agent_connections, agentName) ? agent_connections[agentName] : null;
            const preferred = conn?.in_use.minecraft_version;
            const candidates = [];
            if (preferred && preferred !== 'auto') candidates.push(preferred);
            candidates.push('1.21.11');

            const mod = await import('minecraft-assets');
            const mcAssetsFactory = mod.default || mod;

            for (const ver of candidates) {
                try {
                    const assets = mcAssetsFactory(ver);
                    const item = assets.items && Object.hasOwn(assets.items, itemName) ? assets.items[itemName] : null;
                    const block = assets.blocks && Object.hasOwn(assets.blocks, itemName) ? assets.blocks[itemName] : null;
                    const content = assets.textureContent && Object.hasOwn(assets.textureContent, itemName)
                        ? assets.textureContent[itemName] : null;
                    const tex = content?.texture;
                    if (tex?.startsWith('data:image')) {
                        const base64 = tex.split(',')[1];
                        const img = globalThis.Buffer.from(base64, 'base64');
                        res.setHeader('Content-Type', 'image/png');
                        return res.end(img);
                    }

                    const base = path.resolve(assets.directory);
                    const guessPaths = [
                        path.join(base, 'items', `${itemName}.png`),
                        path.join(base, 'blocks', `${itemName}.png`),
                    ];
                    const fsMod = await import('fs');
                    for (const p of guessPaths) {
                        if (!path.resolve(p).startsWith(base + path.sep)) continue;
                        try {
                            const st = fsMod.lstatSync(p);
                            if (!st.isFile() || st.isSymbolicLink()) continue;
                            const buf = fsMod.readFileSync(p);
                            res.setHeader('Content-Type', 'image/png');
                            return res.end(buf);
                        } catch { /* ignore */ }
                    }
                } catch { /* ignore */ }
            }
            res.setHeader('Content-Type', 'image/svg+xml');
            res.status(404).send('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="100%" height="100%" fill="#444"/><text x="50%" y="55%" font-size="12" fill="#bbb" text-anchor="middle">?</text></svg>');
        } catch {
            res.setHeader('Content-Type', 'image/svg+xml');
            res.status(500).send('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="100%" height="100%" fill="#444"/><text x="50%" y="55%" font-size="12" fill="#bbb" text-anchor="middle">!</text></svg>');
        }
    });

    // The game's own heart and food sprites, for the health and food rows
    const hud_sprites = {
        heart_container: 'heart/container.png', heart_full: 'heart/full.png', heart_half: 'heart/half.png',
        food_empty: 'food_empty.png', food_full: 'food_full.png', food_half: 'food_half.png',
    };
    app.get('/assets/hud/:name.png', controlHttpGate, async (req, res) => {
        const sprite = hud_sprites[req.params.name];
        if (!sprite) return res.status(404).end();
        try {
            const mod = await import('minecraft-assets');
            const mcAssetsFactory = mod.default || mod;
            for (const version of ['1.21.11', '1.21.8', '1.21.6']) {
                try {
                    const assets = mcAssetsFactory(version);
                    const file = path.join(assets.directory, 'gui', 'sprites', 'hud', sprite);
                    if (!existsSync(file)) continue;
                    const png = readFileSync(file);
                    res.setHeader('Content-Type', 'image/png');
                    res.setHeader('Cache-Control', 'max-age=86400');
                    return res.end(png);
                } catch { /* try the next version */ }
            }
            res.status(404).end();
        } catch {
            res.status(404).end();
        }
    });

    io.on('connection', (socket) => {
        let curAgentName = null;
        console.log('Client connected');

        const controlAuthorized = () => {
            const hasAgentCredential = typeof socket.handshake.auth?.agentToken === 'string';
            const hasControlCredential = typeof providedControlToken(socket) === 'string';
            if (hasAgentCredential && !hasControlCredential) return false;
            if (!controlToken) return !host_public;
            return isAuthorizedControlRequest(providedControlToken(socket), controlToken);
        };

        const rejectControl = (callback) => {
            const error = 'Unauthorized MindServer control request.';
            if (typeof callback === 'function') callback({ success: false, error });
            else socket.emit('control-error', { error });
        };

        const requireControl = (callback) => {
            if (controlAuthorized()) return true;
            rejectControl(callback);
            return false;
        };

        const requireAgent = (agentName, callback) => {
            if (isAgentSocketAuthorized(socket, agentName)) return true;
            const error = typeof agentName === 'string'
                ? `Unauthorized agent process '${agentName}'.` : 'Unauthorized agent process.';
            if (typeof callback === 'function') callback({ error });
            else socket.emit('agent-auth-error', { error });
            return false;
        };

        const rejectError = (callback, error) => {
            if (typeof callback === 'function') callback({ success: false, error });
            else socket.emit('control-error', { error });
        };
        const rejectIfBusy = (callback) => {
            if (!session.busy) return false;
            rejectError(callback, 'A session is being saved or loaded.');
            return true;
        };
        const rejectIfAgentBusy = (agentName, callback) => {
            if (!pending_agent_ops.has(agentName)) return false;
            rejectError(callback, `Agent '${agentName}' has an operation in progress.`);
            return true;
        };
        const agentConnection = (agentName) => typeof agentName === 'string'
            && sessions.validAgentName(agentName) && Object.hasOwn(agent_connections, agentName)
            ? agent_connections[agentName] : null;

        if (controlAuthorized()) {
            socket.join(CONTROL_ROOM);
            agentsStatusUpdate(socket);
            socket.emit('session-status', sessionStatus());
        }

        // ---- sessions ----
        socket.on('get-sessions', (callback) => {
            if (!requireControl(callback)) return;
            try { callback?.({ sessions: sessions.listSessions(), current: sessionStatus() }); }
            catch (err) { callback?.({ error: err.message }); }
        });

        socket.on('save-session', (options, callback) => {
            if (!requireControl(callback)) return;
            const { name, world, overwrite } = options ?? {};
            try {
                if (session.busy) throw new Error('A session is being saved or loaded.');
                if (pending_agent_ops.size > 0) throw new Error('An agent operation is in progress.');
                if (!sessions.validName(name)) throw new Error('A name is letters, digits, _ . and -');
                const twin = sessions.caseTwin(name);
                if (twin) throw new Error(`${twin} exists. Session names must differ by more than case.`);
                if (sessions.sessionExists(name) && name !== session.name && !overwrite) {
                    callback?.({ success: false, exists: true, error: `${name} exists.` });
                    return;
                }
                const saved = saveSessionNow(name, world);
                callback?.({ success: true, name, saved: saved.saved });
            } catch (err) {
                callback?.({ success: false, error: err.message });
            }
        });

        socket.on('load-session', async (options, callback) => {
            if (!requireControl(callback)) return;
            const { name, world, copy = false, wake = false, note = '' } = options ?? {};
            if (session.busy) return callback?.({ success: false, error: 'A session is being saved or loaded.' });
            if (pending_agent_ops.size > 0) return callback?.({ success: false, error: 'An agent operation is in progress.' });
            session.busy = true;
            let answer;
            try {
                answer = { success: true, ...await loadSessionNow(name, world, copy, wake, note) };
            } catch (err) {
                console.error(`Loading session ${name} failed:`, err);
                answer = { success: false, error: err.message };
            } finally {
                session.busy = false;
                emitToControl('session-status', sessionStatus());
            }
            // answered once the status is settled, so a page that acts on the answer has been told it is
            callback?.(answer);
        });

        socket.on('end-session', async (options, callback) => {
            if (!requireControl(callback)) return;
            const { save = true, remove = false } = options ?? {};
            if (session.busy) return callback?.({ success: false, error: 'A session is being saved or loaded.' });
            if (pending_agent_ops.size > 0) return callback?.({ success: false, error: 'An agent operation is in progress.' });
            session.busy = true;
            let answer;
            try {
                answer = { success: true, ...await endSessionNow(save, remove) };
            } catch (err) {
                answer = { success: false, error: err.message };
            } finally {
                session.busy = false;
                emitToControl('session-status', sessionStatus());
            }
            callback?.(answer); // after the settled status, as for a load
        });

        socket.on('set-autosave', (on, callback) => {
            if (!requireControl(callback)) return;
            if (rejectIfBusy(callback)) return;
            if (pending_agent_ops.size > 0) return rejectError(callback, 'An agent operation is in progress.');
            setAutosave(!!on);
            callback?.(sessionStatus());
        });

        socket.on('create-agent', async (settings, callback) => {
            if (!requireControl(callback)) return;
            if (rejectIfBusy(callback)) return;
            console.log('API create agent...');
            if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
                callback?.({ success: false, error: 'Settings are required.' });
                return;
            }
            for (const key in settings_spec) {
                if (!Object.hasOwn(settings, key)) {
                    if (settings_spec[key].required) {
                        callback?.({ success: false, error: `Setting ${key} is required` });
                        return;
                    }
                    settings[key] = settings_spec[key].default;
                }
            }
            for (const key of Object.keys(settings)) {
                if (!Object.hasOwn(settings_spec, key)) delete settings[key];
            }
            if (!settings.profile || typeof settings.profile !== 'object' || Array.isArray(settings.profile)) {
                console.error('Agent name is required in profile');
                callback?.({ success: false, error: 'Agent name is required in profile' });
                return;
            }
            const name = settings.profile.name;
            if (!name) {
                console.error('Agent name is required in profile');
                callback?.({ success: false, error: 'Agent name is required in profile' });
                return;
            }
            if (!sessions.validAgentName(name)) {
                callback?.({ success: false, error: `Invalid agent name: ${String(name)}` });
                return;
            }
            if (Object.hasOwn(agent_connections, name)) {
                callback?.({ success: false, error: 'Agent already exists' });
                return;
            }
            if (rejectIfAgentBusy(name, callback)) return;
            pending_agent_ops.add(name);
            let returned;
            try {
                returned = await agent_control.createAgent(settings);
                if (!returned?.success && Object.hasOwn(agent_connections, name)) {
                    try { await agent_control.destroyAgentAndWait(name); }
                    catch { /* best effort cleanup of a failed create */ }
                    delete agent_connections[name];
                }
            } finally {
                pending_agent_ops.delete(name);
            }
            callback?.({ success: !!returned?.success, error: returned?.error });
            agentsStatusUpdate();
        });

        socket.on('get-settings', (agentName, callback) => {
            // an agent process may ask this, so the callback is checked like the name: whatever the client sent
            if (typeof callback !== 'function') callback = null;
            if (!controlAuthorized() && !requireAgent(agentName, callback)) return;
            const conn = agentConnection(agentName);
            if (conn) {
                // the agent's own process asks as it starts, and plays with what it is told here
                if (!controlAuthorized()) {
                    conn.running = { settings: conn.latest, server: conn.server };
                    learnSecrets(conn.latest); // keys.json too, as it is now
                }
                // with the server they were found to mean, and beside it what was set for one ('auto', a port of -1), for
                // a form to show and send back. A change on its way to the agent is told as made, so that a form opened
                // meanwhile doesn't undo it
                const { host, port, minecraft_version } = conn.latest;
                callback?.({ settings: { ...conn.latest, ...conn.server }, entered: { host, port, minecraft_version } });
            } else {
                callback?.({ error: typeof agentName === 'string' ? `Agent '${agentName}' not found.` : 'Agent not found.' });
            }
        });

        socket.on('connect-agent-process', (agentName) => {
            if (!requireAgent(agentName)) return;
            agent_connections[agentName].socket = socket;
            clearAgentWatchdog(agentName);
            curAgentName = agentName;
            socket.join(AGENT_ROOM);
            agentsStatusUpdate();
        });

        socket.on('login-agent', (agentName) => {
            if (!requireAgent(agentName)) return;
            if (agent_connections[agentName]) {
                agent_connections[agentName].socket = socket;
                agent_connections[agentName].in_game = true;
                agent_connections[agentName].stopped = false;
                clearAgentWatchdog(agentName);
                curAgentName = agentName;
                socket.join(AGENT_ROOM);
                agentsStatusUpdate();
            }
            else {
                console.warn(`Unregistered agent ${agentName} tried to login`);
            }
        });

        socket.on('disconnect', () => {
            if (agent_connections[curAgentName]?.socket === socket) {
                console.log(`Agent ${curAgentName} disconnected`);
                agent_connections[curAgentName].in_game = false;
                agent_connections[curAgentName].socket = null;
                agentsStatusUpdate();
                startAgentWatchdog(curAgentName);
            }
            if (agent_listeners.has(socket)) removeListener(socket);
        });

        socket.on('chat-message', (agentName, json) => {
            if (!curAgentName || !requireAgent(curAgentName)) return;
            const target = agentConnection(agentName);
            if (!target?.socket) {
                console.warn(`Agent ${curAgentName} tried to send a message to unavailable agent ${typeof agentName === 'string' ? agentName : '?'}`);
                return;
            }
            console.log(`${curAgentName} sending message to ${agentName}: ${json?.message}`);
            target.socket.emit('chat-message', curAgentName, json);
        });

        // calls off a change of settings that still waits for what the agent is doing. Whoever sent it gets the answer
        socket.on('call-off-agent-settings', (agentName) => {
            if (!requireControl()) return;
            const agent = agentConnection(agentName);
            if (agent?.changing) agent.socket?.emit('call-off-settings');
        });

        // settings changed on the page. A connected agent takes up what it can as it plays (settings_change.js), and
        // restarts when one of them needs it. {restart: false} puts that off: what needs it waits for the next restart,
        // and {restart: true} restarts it whatever changed. One that is not connected has no
        // socket (asking for it took the whole MindServer down): it keeps them for its next start, which is now
        // with {start: true}. A start that comes of this prompts the agent with its first message, if it has one,
        // in place of the word that it was restarted. The agent's server is looked for before either
        socket.on('set-agent-settings', async (agentName, settings, options, callback) => {
            if (typeof options === 'function') [options, callback] = [{}, options];
            if (!requireControl(callback)) return;
            if (rejectIfBusy(callback)) return;
            if (rejectIfAgentBusy(agentName, callback)) return;
            const agent = agentConnection(agentName);
            if (!agent) {
                rejectError(callback, `Agent '${agentName}' not found.`);
                return;
            }
            if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
                rejectError(callback, 'Settings must be an object.');
                return;
            }
            if (!settings.profile || typeof settings.profile !== 'object' || Array.isArray(settings.profile)) {
                rejectError(callback, 'Profile must be an object.');
                return;
            }
            if (!sessions.validAgentName(settings.profile.name) || settings.profile.name !== agentName) {
                rejectError(callback, `Invalid agent name: ${String(settings.profile.name)}`);
                return;
            }
            // the agent changes its modes itself as it plays, so a form that says nothing of them means those it has now
            if (settings.profile.modes === undefined && agent.settings.profile?.modes)
                settings = { ...settings, profile: { ...settings.profile, modes: agent.settings.profile.modes } };
            const first = typeof settings.init_message === 'string' && settings.init_message.trim() ? settings.init_message : null;
            if (agent.socket) {
                const running = agent.running ?? agent;
                const changed = changedSettings(settings_spec, agent.latest, settings);
                // one put back to what the agent runs with needs no restart any more
                const waiting = changedSettings(settings_spec, running.settings, settings).restart;
                if (!(options?.restart ?? changed.restart.some(key => waiting.includes(key)))) {
                    if (agent.changing) return rejectError(callback, `${agentName} is still taking up an earlier change.`);
                    if (changed.live.length) {
                        // a feature waits for the action under way, so the answer can take a while. An agent that goes
                        // first gets them at its next start, unless it was restarted with others meanwhile
                        const before = agent.settings;
                        const now = { ...settingsForNow(settings_spec, running.settings, settings), ...running.server };
                        agent.changing = settings;
                        learnSecrets(settings); // its process may print them before it answers
                        const answer = await answerOf(agent.socket, 'apply-settings', now, changed.live);
                        agent.changing = null;
                        if (answer?.success === false) return rejectError(callback, answer.error);
                        if (agentConnection(agentName) !== agent) return rejectError(callback, `Agent '${agentName}' not found.`);
                        if (agent.settings !== before) {
                            const undone = changedSettings(settings_spec, settings, agent.settings).live.filter(key => changed.live.includes(key));
                            return undone.length ? rejectError(callback, `Not applied: a later change took its place (${undone.join(', ')}).`)
                                : callback?.({ success: true });
                        }
                    }
                    agent.keepSettings(settings, changed);
                    if (changed.start.includes('init_message')) agent_control.setRestartMessage(agentName, first);
                    agentsStatusUpdate();
                    return callback?.({ success: true });
                }
            }
            agent.setSettings(settings);
            const agentProcess = agent_control.getAgentProcess(agentName);
            if (!agent.socket && agentProcess?.setInitialOptions) {
                // Apply only to a stopped agent: keep the edited first message for its first start.
                const current = agentProcess.initial_options || {};
                agentProcess.setInitialOptions({
                    load_memory: settings.load_memory ?? current.load_memory ?? agent.settings.load_memory ?? false,
                    init_message: first,
                    note: current.note ?? null,
                });
            }
            if (agent.socket) {
                await agent_control.findAgentServer?.(agentName);
                agent_control.setRestartMessage(agentName, first);
                agent.socket?.emit('restart-agent');
            }
            else if (options?.start) {
                agent.stopped = false;
                agent_control.setRestartMessage(agentName, first);
                const started = await agent_control.startAgent(agentName);
                if (started?.success === false) return rejectError(callback, `The settings are kept, but ${agentName} did not start with them: ${started.error}`);
            }
            agentsStatusUpdate();
            callback?.({ success: true });
        });

        socket.on('restart-agent', async (agentName, callback) => {
            if (!requireControl(callback)) return;
            if (rejectIfBusy(callback)) return;
            if (rejectIfAgentBusy(agentName, callback)) return;
            const agent = agentConnection(agentName);
            if (!agent) {
                rejectError(callback, `Agent '${agentName}' not found.`);
                return;
            }
            console.log(`Restarting agent: ${agentName}`);
            // a connected agent ends its process, which starts it again. One that is not connected is started here
            if (!agent.socket) {
                agent.stopped = false;
                const started = await agent_control.startAgent(agentName);
                callback?.(started?.success === false ? started : { success: true });
                return;
            }
            // settings that waited for this may name another server
            if (agent.restart_for.length) {
                try { await agent_control.findAgentServer?.(agentName); }
                catch (error) { return rejectError(callback, `${agentName} was not restarted: ${error.message}`); }
            }
            // it can have gone while its server was looked for
            agent.socket?.emit('restart-agent');
            callback?.({ success: true });
        });

        socket.on('stop-agent', (agentName, callback) => {
            if (!requireControl(callback)) return;
            if (rejectIfBusy(callback)) return;
            if (rejectIfAgentBusy(agentName, callback)) return;
            const agent = agentConnection(agentName);
            if (!agent) {
                rejectError(callback, `Agent '${agentName}' not found.`);
                return;
            }
            agent.stopped = true; // kept with the session
            agent_control.stopAgent(agentName);
            callback?.({ success: true });
        });

        // answered once the agent's server has been looked for
        socket.on('start-agent', async (agentName, callback) => {
            if (!requireControl(callback)) return;
            if (rejectIfBusy(callback)) return;
            if (rejectIfAgentBusy(agentName, callback)) return;
            const agent = agentConnection(agentName);
            if (!agent) {
                rejectError(callback, `Agent '${agentName}' not found.`);
                return;
            }
            agent.stopped = false;
            const started = await agent_control.startAgent(agentName);
            callback?.(started?.success === false ? started : { success: true });
        });

        socket.on('destroy-agent', async (agentName, callback) => {
            if (!requireControl(callback)) return;
            if (rejectIfBusy(callback)) return;
            if (rejectIfAgentBusy(agentName, callback)) return;
            const agent = agentConnection(agentName);
            if (!agent) {
                rejectError(callback, `Agent '${agentName}' not found.`);
                return;
            }
            pending_agent_ops.add(agentName);
            clearAgentWatchdog(agentName);
            try {
                await agent_control.destroyAgentAndWait(agentName);
                if (agent_connections[agentName] === agent) delete agent_connections[agentName];
                agentsStatusUpdate();
                callback?.({ success: true });
            } catch (err) {
                rejectError(callback, err.message);
            } finally {
                pending_agent_ops.delete(agentName);
            }
        });

        socket.on('stop-all-agents', (callback) => {
            if (!requireControl(callback)) return;
            if (rejectIfBusy(callback)) return;
            console.log('Killing all agents');
            for (const agentName in agent_connections) {
                agent_connections[agentName].stopped = true;
                agent_control.stopAgent(agentName);
            }
            callback?.({ success: true });
        });

        socket.on('shutdown', () => {
            if (!requireControl()) return;
            shutdown();
        });

        socket.on('send-message', (agentName, data) => {
            if (!requireControl()) return;
            const agent = agent_connections[agentName];
            if (!agent?.socket) {
                console.warn(`Agent ${agentName} not in game, cannot send message via MindServer.`);
                return;
            }
            try {
                agent.socket.emit('send-message', data);
            } catch (error) {
                console.error('Error: ', error);
            }
        });

        // shows or hides what an agent sees. Its browser viewer is an iframe on the page; view_on says if it shows.
        socket.on('set-view', (agentName, on, callback) => {
            if (!requireControl(callback)) return;
            if (rejectIfBusy(callback)) return;
            const agent = agentConnection(agentName);
            if (!agent) {
                rejectError(callback, `Agent '${agentName}' not found.`);
                return;
            }
            agent.view_on = !!on;
            agentsStatusUpdate();
            callback?.({ success: true });
        });

        // the commands an agent has, as data, so the page can build a form for each without knowing them
        socket.on('get-commands', (agentName, callback) => {
            if (!requireControl(callback)) return;
            const agent = agent_connections[agentName];
            if (!agent?.socket || !agent.in_game) return callback?.({ error: `${agentName} is not in game.` });
            agent.socket.timeout(5000).emit('get-commands', (err, commands) => {
                callback?.(err ? { error: `${agentName} did not answer.` } : { commands });
            });
        });

        // asks a bot something a module of its answers (src/agent/page/points.js): {result} or {error}
        socket.on('ask-bot', (agentName, name, args, callback) => {
            if (!requireControl(callback)) return;
            if (typeof callback !== 'function') return;
            const agent = agentConnection(agentName);
            if (!agent?.socket || !agent.in_game) return callback({ error: `${typeof agentName === 'string' ? agentName : 'The bot'} is not in game.` });
            agent.socket.timeout(10000).emit('ask-bot', name, args ?? {}, (err, res) => {
                callback(err ? { error: `${agentName} did not answer.` } : res);
            });
        });

        // an agent's conversation as the model sees it now: {turns: [{role, content}], memory}, and with the option
        // {system_prompt: true} also system_prompt, the one its last conversation request was sent with
        socket.on('get-history', (agentName, options, callback) => {
            if (typeof options === 'function') [options, callback] = [{}, options];
            if (!requireControl(callback)) return;
            const agent = agent_connections[agentName];
            if (!agent?.socket || !agent.in_game) return callback?.({ error: `${agentName} is not in game.` });
            agent.socket.timeout(5000).emit('get-history', options ?? {}, (err, res) => {
                callback?.(err ? { error: `${agentName} did not answer.` } : res);
            });
        });

        // runs a command as {name, params}. the callback gets what it reported once it has finished, which for an action can take minutes
        socket.on('run-command', (agentName, command, callback) => {
            if (!requireControl(callback)) return;
            const agent = agent_connections[agentName];
            if (!agent?.socket || !agent.in_game) return callback?.({ error: `${agentName} is not in game.` });
            if (!command || typeof command !== 'object') return callback?.({ error: 'The command has no "name".' });
            const { from, ...rest } = command;
            const source = typeof from === 'string' && from.trim() ? from : 'ADMIN';
            // the answer comes once, whichever is first: the agent's, its disconnecting (a restart or a crash,
            // after which it never will), or the time allowed running out
            const agent_socket = agent.socket;
            let answered = false;
            const answer = (res) => {
                if (answered) return;
                answered = true;
                agent_socket.off('disconnect', onDisconnect);
                callback?.(res);
            };
            const onDisconnect = () => answer({ error: `${agentName} disconnected before it answered.` });
            agent_socket.once('disconnect', onDisconnect);
            agent_socket.timeout(run_command_ms).emit('run-command', source, rest, (err, res) => {
                answer(err ? { error: `${agentName} did not answer within ${Math.round(run_command_ms / 1000)} s.` } : res);
            });
        });

        // switches one of an agent's modes. it is kept in the agent's profile here too, so a restart does not undo it
        socket.on('set-mode', (agentName, mode_name, on, callback) => {
            if (!requireControl(callback)) return;
            const agent = agent_connections[agentName];
            if (!agent?.socket || !agent.in_game) return callback?.({ error: `${agentName} is not in game.` });
            agent.socket.timeout(5000).emit('set-mode', mode_name, !!on, (err, res) => {
                if (err) return callback?.({ error: `${agentName} did not answer.` });
                if (res?.modes) {
                    // every mode, not only this one: a profile that sets some modes no longer gets the base profile's for the rest
                    const profile = agent.settings.profile ??= {};
                    profile.modes = Object.fromEntries(res.modes.filter(mode => typeof mode?.name === 'string').map(mode => [mode.name, mode.on]));
                }
                callback?.(res);
            });
        });

        // an agent switched one of its own modes with the setMode command, and says how they all stand now. Kept
        // in its profile here as a switch on the page is, so that a restart or a loaded session does not undo it
        socket.on('modes-changed', (modes) => {
            if (!curAgentName || !requireAgent(curAgentName)) return;
            const agent = agent_connections[curAgentName];
            if (!agent || !Array.isArray(modes)) return;
            const profile = agent.settings.profile ??= {};
            profile.modes = Object.fromEntries(modes.filter(mode => typeof mode?.name === 'string').map(mode => [mode.name, !!mode.on]));
        });

        // what a profile gets for the keys it leaves out, under a base profile: the page shows these where a profile sets nothing
        socket.on('get-profile-defaults', (base_profile, profile_options, callback) => {
            if (typeof profile_options === 'function') [profile_options, callback] = [null, profile_options];
            if (!requireControl(callback)) return;
            try {
                callback?.({ defaults: profileDefaults(base_profile, profile_options) });
            } catch (error) {
                callback?.({ error: error.message });
            }
        });

        // what keeps the bots from playing as their settings say: [{agent, id, what, fix}]
        socket.on('get-setup', async (callback) => {
            if (!requireControl(callback)) return;
            try { callback?.({ problems: await setupProblems() }); }
            catch (err) { callback?.({ error: err.message }); }
        });

        // tries the models that settings name, saved or not: one small request each, which costs what it costs. The
        // page asks when its user presses Test, and nothing else does. One test at a time
        socket.on('test-models', async (settings, callback) => {
            if (!requireControl(callback)) return;
            if (typeof callback !== 'function') return;
            if (!settings?.profile || typeof settings.profile !== 'object') return callback({ error: 'Settings with a profile are required.' });
            if (testing_models) return callback({ error: 'Another test is still running.' });
            testing_models = true;
            try { callback({ results: await try_models(settings, { defaults: defaultsFor(settings) }) }); }
            catch (err) { callback({ error: err.message }); }
            finally { testing_models = false; }
        });

        // the records of bot messages: {} without messageBot, kept for API compatibility
        socket.on('get-bot-messages', (callback) => {
            if (!requireControl(callback)) return;
            callback?.(bot_messages);
        });

        socket.on('get-saved-bot-messages', (name, callback) => {
            if (!requireControl(callback)) return;
            try { callback?.({ records: sessions.readConversations(name) }); }
            catch (err) { callback?.({ error: err.message }); }
        });

        // the bots' histories, read from their folders: those of the agents there are now (session ''), or of a
        // saved session without loading it. Answers {bots: [{name, total}], bot, turns, next, total}: every bot
        // with how many turns it has had, and a page of one bot's (see historyPage), the first bot's if none is named
        socket.on('get-bot-history', (sessionName, options, callback) => {
            if (typeof options === 'function') [options, callback] = [{}, options];
            if (!requireControl(callback)) return;
            try {
                const saved_session = typeof sessionName === 'string' ? sessionName : '';
                options = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
                let names, dir;
                if (saved_session) {
                    const data = sessions.readSession(saved_session);
                    names = data.agents.map(agent => agent?.name).filter(sessions.validAgentName);
                    dir = sessions.sessionBots(saved_session);
                } else {
                    names = Object.keys(agent_connections).filter(sessions.validAgentName);
                    dir = sessions.dirs.bots;
                }
                const bots = names.map(name => ({ name, total: historyLength(path.join(dir, name)) }));
                const bot = names.includes(options.bot) ? options.bot : names[0] ?? null;
                callback?.({
                    bots, bot,
                    ...(bot ? historyPage(path.join(dir, bot), options) : { turns: [], next: 0, total: 0 }),
                });
            } catch (err) { callback?.({ error: err.message }); }
        });

        // what every agent in the game is doing now: [{name, status, action}]
        socket.on('get-agent-statuses', async (callback) => {
            if (!requireControl(callback)) return;
            try {
                const names = Object.keys(agent_connections).filter(name => agent_connections[name].in_game && agent_connections[name].socket);
                callback?.(await Promise.all(names.map(name => new Promise(resolve => {
                    agent_connections[name].socket.timeout(2000).emit('get-status', (err, state) => {
                        resolve(err ? { name, status: 'no answer' } : { name, ...state });
                    });
                }))));
            } catch (err) {
                console.error('Error getting agent statuses:', err);
                callback?.([]);
            }
        });

        // a page of the firehose, going back from an event: see firehosePage
        socket.on('get-firehose', (options, callback) => {
            if (typeof options === 'function') [options, callback] = [{}, options];
            if (!requireControl(callback)) return;
            try { callback?.(firehosePage(options ?? {})); }
            catch (err) { callback?.({ error: err.message }); }
        });

        // the Records pages can show a saved session without loading it: its conversations as {records}, and a
        // page of its firehose (see firehosePage), both read from the save
        socket.on('get-saved-firehose', async (name, options, callback) => {
            if (typeof options === 'function') [options, callback] = [{}, options];
            if (!requireControl(callback)) return;
            try {
                sessions.readSession(name);
                callback?.(await savedFirehosePage(sessions.sessionFirehose(name), options ?? {}));
            } catch (err) { callback?.({ error: err.message }); }
        });

        socket.on('bot-output', (agentName, message) => {
            if (!requireAgent(agentName)) return;
            const text = sanitizeDisplayText(message);
            emitToControl('bot-output', agentName, text);
            // and into the firehose: the log of all that the agents say, which its page follows as it grows
            try {
                emitToControl('firehose', logEvent(agentName, text));
            } catch (error) {
                console.error('Firehose write failed:', error);
            }
        });

        // a line of a bot's live log, new or changed: kept, and passed on to the pages as it comes
        socket.on('bot-log', (line) => {
            if (!curAgentName || !requireAgent(curAgentName)) return;
            if (agent_connections[curAgentName]?.log.put(line)) emitToControl('bot-log', curAgentName, line);
        });

        // the live log so far, with the end of what the bot's process has printed (its output.log), or with {since},
        // the `output_size` of the answer before, what it has printed after that, as much as one answer holds
        socket.on('get-bot-log', (agentName, options, callback) => {
            if (typeof options === 'function') [options, callback] = [{}, options];
            if (!requireControl(callback)) return;
            const agent = agentConnection(agentName);
            if (!agent) return callback?.({ error: `Agent '${typeof agentName === 'string' ? agentName : '?'}' not found.` });
            const { text, size } = endOf(path.join(sessions.dirs.bots, agentName, 'output.log'), undefined, options?.since);
            learnSecrets(agent.settings);
            callback?.({
                on: agent.settings?.live_log === true, lines: agent.log.list(),
                output: withoutSecretFields(scrubber([...seen_secrets])(text)), output_size: size,
            });
        });

        // the browser viewer is optional: the agent process reports whether it started so the page does not
        // load a dead iframe when prismarine-viewer is missing or failed.
        socket.on('viewer-status', (status) => {
            if (!curAgentName || !requireAgent(curAgentName)) return;
            const agent = agent_connections[curAgentName];
            if (!agent) return;
            agent.viewer_available = status?.available !== false;
            agent.viewer_error = typeof status?.error === 'string' && status.error ? status.error.slice(0, 500) : null;
            agentsStatusUpdate();
        });

        socket.on('listen-to-agents', () => {
            if (!requireControl()) return;
            addListener(socket);
        });
    });

    server.listen(port, host, () => {
        console.log(`MindServer running on port ${port} on host ${host}`);
    });

    return server;
}

function agentsStatusUpdate(socket) {
    if (!io) return;
    const agents = [];
    for (const agentName in agent_connections) {
        const conn = agent_connections[agentName];
        agents.push({
            name: agentName,
            in_game: conn.in_game,
            viewerPort: conn.viewer_port,
            viewer_available: conn.viewer_available,
            viewer_error: conn.viewer_error,
            socket_connected: !!conn.socket,
            view_on: conn.view_on,
            // what the page draws a card with, so it keeps no copy of the agent's settings that can go stale
            host: conn.playing.host,
            port: conn.playing.port,
            minecraft_version: conn.playing.minecraft_version,
            render_bot_view: conn.settings?.render_bot_view === true,
            // the settings that wait for its restart, said by its restart button
            restart_for: conn.restart_for,
        });
    }

    if (socket) {
        socket.emit('agents-status', agents);
        return;
    }
    io.to(CONTROL_ROOM).emit('agents-status', agents);
    io.to(AGENT_ROOM).emit('agents-status', agents);
}

const STATE_POLL_INTERVAL_MS = 1000;
const STATE_REQUEST_TIMEOUT_MS = 2000;
let listenerInterval = null;
let statePollInFlight = false;

function requestAgentState(agentName, agent) {
    return new Promise((resolve, reject) => {
        if (!agent.socket) {
            reject(new Error(`Agent ${agentName} has no connected socket`));
            return;
        }

        agent.socket.timeout(STATE_REQUEST_TIMEOUT_MS).emit('get-full-state', (error, state) => {
            if (error) {
                reject(new Error(`Timed out waiting for ${agentName} state`, { cause: error }));
                return;
            }
            resolve(state);
        });
    });
}

async function pollAgentStates() {
    if (statePollInFlight) return;
    statePollInFlight = true;

    try {
        const states = {};
        const entries = Object.entries(agent_connections)
            .filter(([, agent]) => agent.in_game);

        await Promise.all(entries.map(async ([agentName, agent]) => {
            try {
                states[agentName] = await requestAgentState(agentName, agent);
            } catch (error) {
                states[agentName] = { error: String(error) };
            }
        }));

        for (let listener of agent_listeners) {
            listener.emit('state-update', states);
        }
    } finally {
        statePollInFlight = false;
    }
}

function addListener(listener_socket) {
    if (agent_listeners.has(listener_socket)) return;
    agent_listeners.add(listener_socket);

    if (agent_listeners.size === 1) {
        listenerInterval = setInterval(() => {
            void pollAgentStates();
        }, STATE_POLL_INTERVAL_MS);
        listenerInterval.unref?.();
    }
}

function removeListener(listener_socket) {
    agent_listeners.delete(listener_socket);
    if (agent_listeners.size === 0) {
        clearInterval(listenerInterval);
        listenerInterval = null;
    }
}

/** Stops the server and its timers. For tests: a MindServer otherwise runs until its process ends. */
export function closeMindServer() {
    runAutosave(false);
    clearInterval(listenerInterval);
    listenerInterval = null;
    statePollInFlight = false;
    for (const agent of Object.keys(agent_connections)) {
        clearAgentWatchdog(agent);
        delete agent_connections[agent];
    }
    agent_listeners.clear();
    seen_secrets.clear();
    for (const group of Object.keys(bot_messages)) delete bot_messages[group];
    Object.assign(session, { name: null, saved: null, world: null, autosave: false, autosave_error: null, busy: false, loading: false });
    closeFirehose();
    restore_session = sessions.restoreSession;
    const closing = io;
    io = null;
    server = null;
    bind_host = null;
    return new Promise(resolve => {
        if (!closing) resolve();
        else closing.close(() => resolve());
    });
}

export const getIO = () => io;
export const getServer = () => server;
/** The address the MindServer listens on, or null when there is none. */
export const getBindHost = () => bind_host;
export const numStateListeners = () => agent_listeners.size;
