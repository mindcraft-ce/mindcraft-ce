import { existsSync, mkdirSync, readdirSync, statSync, lstatSync, copyFileSync, utimesSync, rmSync, readFileSync, writeFileSync, renameSync, openSync, readSync, closeSync, appendFileSync, accessSync, constants as fsConstants } from 'fs';
import { randomUUID } from 'crypto';
import path from 'path';
import { moveAside } from '../agent/scope/files.js';

// Sessions: a set of agents and all they have on disk, saved under a name and loaded again later.
//
//   bots/                the working copy. Agents write here as they run, and it is what a load replaces
//   sessions/<name>/     a save. Nothing writes here but a save of that name
//     session.json       its name, when it was saved, the Minecraft world it was in, and every agent's settings
//                        and whether it was connected
//     bots/<agent>/      each agent's folder as it was: memory, histories, code, profile, program output
//     firehose.jsonl     all the agents said
//     conversations.json what they sent each other
//
// The Minecraft world itself is not part of a session: session.json only says where it was.
//
// A load replaces the working folders of the session's agents, and only those. What a replaced folder held is
// moved aside, whole, to bots/<agent>.replaced-<time>: a bot folder is never deleted, and is never read file by
// file, so whatever an agent keeps in it travels with it.
//
// This file is the part that touches the disk. It starts and stops nothing: the MindServer does that around it.

/** Where the working copy and the saves are. Point them elsewhere with setDirs before anything is saved or loaded. */
export const dirs = { bots: './bots', sessions: './sessions' };
export function setDirs({ bots, sessions } = {}) {
    if (bots) dirs.bots = bots;
    if (sessions) dirs.sessions = sessions;
}

export const MAX_SESSION_NAME_LENGTH = 64;

const settings_spec = JSON.parse(readFileSync(new URL('./public/settings_spec.json', import.meta.url), 'utf8'));

/**
 * The agent settings that say which Minecraft server a session is in. Each is an agent setting, with the type
 * (and, where it has them, the options) settings_spec.json gives it.
 */
export const WORLD_KEYS = ['host', 'port', 'minecraft_version', 'auth'];

/** Whether a value is one a world key can have: of its setting's type, one of its options, and not empty. */
function worldValueOk(key, value) {
    const spec = settings_spec[key];
    if (!spec || typeof value !== spec.type) return false;
    if (typeof value === 'number' && !Number.isFinite(value)) return false;
    if (typeof value === 'string' && !value.trim()) return false;
    return !Array.isArray(spec.options) || spec.options.includes(value);
}

/**
 * The world keys of an object (a session's world, or an agent's settings) that have a usable value. Anything
 * else is left out: a value of the wrong type, or an empty one, would otherwise be put on every agent at a load.
 */
export function cleanWorld(world) {
    const clean = {};
    if (!world || typeof world !== 'object' || Array.isArray(world)) return clean;
    for (const key of WORLD_KEYS) {
        if (worldValueOk(key, world[key])) clean[key] = world[key];
    }
    return clean;
}

/** A session's name is also its folder's: letters, digits, and _ . - inside it. */
export const validName = (name) => typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(name) && !name.endsWith('.');
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function lstatOrNull(file) {
    try { return lstatSync(file); } catch { return null; }
}
function assertNotSymlink(file, label = file) {
    const stat = lstatOrNull(file);
    if (stat?.isSymbolicLink()) throw new Error(`Refusing to follow symbolic link: ${label}`);
    return stat;
}
const sessionDir = (name) => {
    if (!validName(name)) throw new Error('A name is letters, digits, _ . and -, starting with a letter or digit.');
    const dir = path.join(dirs.sessions, name);
    assertNotSymlink(dir, `session folder ${name}`);
    return dir;
};

/** An agent's name is its folder under bots/: never a path of its own, and never a prototype key. */
export const validAgentName = (name) => typeof name === 'string'
    && /^[A-Za-z0-9_-]{1,64}$/.test(name) && !PROTOTYPE_KEYS.has(name);
function agentDir(base, name) {
    if (!validAgentName(name)) throw new Error(`Invalid agent name: ${String(name ?? '')}`);
    const root = path.resolve(base);
    const target = path.resolve(root, name);
    if (target !== root && !target.startsWith(root + path.sep)) throw new Error(`Invalid agent name: ${name}`);
    assertNotSymlink(target, `agent folder ${name}`);
    return target;
}
export const sessionExists = (name) => {
    try {
        if (!validName(name)) return false;
        const dir = path.join(dirs.sessions, name);
        assertNotSymlink(dir, `session folder ${name}`);
        const file = path.join(dir, 'session.json');
        const stat = lstatOrNull(file);
        return !!stat && !stat.isSymbolicLink();
    } catch { return false; }
};
export const sessionFirehose = (name) => {
    const file = path.join(sessionDir(name), 'firehose.jsonl');
    assertNotSymlink(file, `session firehose ${name}`);
    return file;
};
export const sessionBots = (name) => {
    const bots_dir = path.join(sessionDir(name), 'bots');
    assertNotSymlink(bots_dir, `session bots folder ${name}`);
    return bots_dir;
};

/**
 * Makes to the same as from, touching only what differs: a file is copied when its size or the time it was last
 * written is not the same, and what from no longer has is removed. A save every half minute costs what changed.
 * The agents may be writing in from all the while: their temporary files are left out, and a file that is gone
 * by the time it is copied is taken as not there. Returns how many files were copied.
 */
export function syncDir(from, to) {
    const fromStat = assertNotSymlink(from, from);
    if (!fromStat?.isDirectory()) throw new Error(`Not a directory: ${from}`);
    const toStat = assertNotSymlink(to, to);
    if (toStat && !toStat.isDirectory()) throw new Error(`Not a directory: ${to}`);
    mkdirSync(to, { recursive: true });
    let copied = 0;
    const names = new Set(readdirSync(from).filter(name => !TEMPORARY.test(name)));
    for (const name of names) {
        const source = path.join(from, name), target = path.join(to, name);
        const stat = assertNotSymlink(source, source);
        if (!stat) { names.delete(name); continue; } // gone since it was listed
        if (stat.isDirectory()) {
            const targetStat = assertNotSymlink(target, target);
            if (targetStat && !targetStat.isDirectory()) rmSync(target, { force: true });
            copied += syncDir(source, target);
            continue;
        }
        if (!stat.isFile()) continue; // sockets, pipes and devices are not part of a save
        let have = assertNotSymlink(target, target);
        if (have?.isDirectory()) { rmSync(target, { recursive: true, force: true }); have = null; }
        if (have && have.size === stat.size && Math.abs(have.mtimeMs - stat.mtimeMs) < 2) continue;
        try {
            // a log that only grows is brought up to date by adding what is new, where the copy is its beginning
            if (APPEND_ONLY.test(name) && have && continues(source, target, have.size, stat.size)) copyGrown(source, target, true);
            else copyFileSync(source, target);
            utimesSync(target, stat.atime, stat.mtime); // a copy is written now, and would look changed next time
        } catch (error) {
            if (error?.code !== 'ENOENT') throw error;
            names.delete(name); // gone since it was listed: not part of this save
            continue;
        }
        copied++;
    }
    for (const name of readdirSync(to)) {
        if (!names.has(name)) rmSync(path.join(to, name), { recursive: true, force: true });
    }
    return copied;
}

/** Refuses a tree containing symlinks that would escape the working/saved folder. */
function validateTree(root) {
    const stat = assertNotSymlink(root, root);
    if (!stat) return;
    if (stat.isDirectory()) {
        accessSync(root, fsConstants.R_OK | fsConstants.X_OK);
        for (const name of readdirSync(root)) validateTree(path.join(root, name));
        return;
    }
    if (stat.isFile()) accessSync(root, fsConstants.R_OK);
}

/** Files in an agent's folder that are only ever added to: logs, and logs of one JSON object a line. */
const APPEND_ONLY = /\.(?:log|jsonl)$/;
/**
 * Files written to be renamed over another a moment later (memory.json.<pid>.tmp, <file>.tmp-<pid>-<random>): never
 * part of a save, and gone by the time anything would read them.
 */
const TEMPORARY = /\.tmp(?:$|[.-])/;

/**
 * Whether a shorter copy is the beginning of a file: told by the last few thousand bytes of the copy, which have
 * to be the same in the file at the same place. Two logs that are not the same log do not agree there.
 */
function continues(file, copy, copy_size, file_size) {
    if (copy_size === 0 || copy_size > file_size) return false;
    const length = Math.min(4096, copy_size), at = copy_size - length;
    const a = Buffer.alloc(length), b = Buffer.alloc(length);
    const fa = openSync(file, 'r'), fb = openSync(copy, 'r');
    try { return readSync(fa, a, 0, length, at) === length && readSync(fb, b, 0, length, at) === length && a.equals(b); }
    finally { closeSync(fa); closeSync(fb); }
}

/**
 * Brings a copy of a file that only grows up to date by adding what is new. `same` says the copy is of this very
 * log, an earlier and shorter state of it: if it is not, the whole file is copied.
 */
function copyGrown(from, to, same) {
    const fromStat = assertNotSymlink(from, from);
    if (!fromStat?.isFile()) throw new Error(`Not a file: ${from}`);
    const size = fromStat.size;
    let have = -1;
    const toStat = assertNotSymlink(to, to);
    if (toStat?.isDirectory()) { rmSync(to, { recursive: true, force: true }); }
    else if (toStat) have = toStat.size;
    // The save must really be a shorter copy of this very log before appending to it: a diverged log
    // (different events with the same id) is replaced whole instead of being corrupted.
    if (!same || have < 0 || have > size || (have > 0 && !continues(from, to, have, size))) {
        copyFileSync(from, to);
        return;
    }
    if (have === size) return;
    const fd = openSync(from, 'r');
    try {
        const buffer = Buffer.alloc(Math.min(size - have, 1 << 20));
        for (let at = have; at < size;) {
            const read = readSync(fd, buffer, 0, Math.min(buffer.length, size - at), at);
            if (read <= 0) break;
            appendFileSync(to, buffer.subarray(0, read));
            at += read;
        }
    } finally { closeSync(fd); }
}

function writeJson(file, value) {
    writeFileSync(file + '.tmp', JSON.stringify(value, null, 2));
    renameSync(file + '.tmp', file); // whole or not at all: a save cut short leaves the last session.json
}

/**
 * Saves a session, over the one of that name if there is one.
 *   agents         [{name, settings, connected}]: every agent, the settings the MindServer holds for it, and
 *                  whether it is connected, which is anything but false
 *   world          {host, port, minecraft_version, auth}: the Minecraft server the session is in (see cleanWorld)
 *   conversations  the bot messages, as the MindServer keeps them
 *   firehose       {file, id}: the working firehose log, and the id of the log it is
 *   meta           anything else to keep in session.json, like {autosave}: whether the session saves itself
 * Returns the session as it is now in session.json.
 */
export function saveSession({ name, agents = [], world = null, conversations = {}, firehose = null, meta = {} }) {
    const dir = sessionDir(name);
    const savedBots = path.join(dir, 'bots');
    const savedBotsStat = assertNotSymlink(savedBots, `session bots folder ${name}`);
    if (savedBotsStat && !savedBotsStat.isDirectory())
        throw new Error(`Session ${name} has an invalid bots folder.`);
    mkdirSync(savedBots, { recursive: true });
    const before = readSession(name, false);
    for (const agent of agents) {
        const working = agentDir(dirs.bots, agent.name), saved = agentDir(path.join(dir, 'bots'), agent.name);
        const working_stat = lstatOrNull(working);
        if (working_stat) syncDir(working, saved);
        else {
            // A missing working folder must not leave stale files from an earlier save behind.
            rmSync(saved, { recursive: true, force: true });
            mkdirSync(saved, { recursive: true });
        }
    }
    // an agent that is no longer in the session is no longer in its save
    const kept = new Set(agents.map(agent => agent.name));
    for (const folder of readdirSync(path.join(dir, 'bots'))) {
        if (!kept.has(folder)) rmSync(path.join(dir, 'bots', folder), { recursive: true, force: true });
    }
    if (firehose?.file) {
        const workingStat = lstatOrNull(firehose.file);
        if (workingStat?.isSymbolicLink()) throw new Error(`Refusing to follow symbolic link: ${firehose.file}`);
        if (workingStat) {
            const target = path.join(dir, 'firehose.jsonl');
            assertNotSymlink(target, target);
            copyGrown(firehose.file, target, !!firehose.id && before?.firehose_id === firehose.id);
        }
    }
    writeJson(path.join(dir, 'conversations.json'), conversations);
    const session = {
        ...meta,
        name,
        saved: Date.now(),
        world: cleanWorld(world),
        firehose_id: firehose?.id ?? null,
        agents: agents.map(agent => ({ name: agent.name, settings: agent.settings, connected: agent.connected !== false })),
    };
    writeJson(path.join(dir, 'session.json'), session);
    return session;
}

/** A session's session.json, or with must_exist false, null when there is none. */
export function readSession(name, must_exist = true) {
    const dir = sessionDir(name);
    const file = path.join(dir, 'session.json');
    const stat = lstatOrNull(file);
    if (stat?.isSymbolicLink()) throw new Error(`Refusing to follow symbolic link: ${file}`);
    if (!stat) {
        if (must_exist) throw new Error(`There is no session named ${name}.`);
        return null;
    }
    return JSON.parse(readFileSync(file, 'utf8'));
}

/**
 * Checks a session can be read and restored before anything running is touched: its schema, its agents'
 * names and settings, its conversations and every file tree that will be copied.
 */
export function validateSession(name) {
    const session = readSession(name);
    if (!session || typeof session !== 'object' || Array.isArray(session))
        throw new Error(`Session ${name} is not valid.`);
    if (!Array.isArray(session.agents))
        throw new Error(`Session ${name} has no agent list.`);
    // values in it that can't be used are left out where it is read (cleanWorld), and do not stop a load
    if (session.world !== null && session.world !== undefined
        && (typeof session.world !== 'object' || Array.isArray(session.world)))
        throw new Error(`Session ${name} has an invalid world.`);
    const dir = sessionDir(name);
    const savedBots = path.join(dir, 'bots');
    const savedBotsStat = assertNotSymlink(savedBots, `session bots folder ${name}`);
    if (savedBotsStat && !savedBotsStat.isDirectory())
        throw new Error(`Session ${name} has an invalid bots folder.`);
    if (savedBotsStat) validateTree(savedBots);
    const seen = new Set();
    for (const agent of session.agents) {
        if (!agent || typeof agent !== 'object' || Array.isArray(agent))
            throw new Error(`Session ${name} has an invalid agent entry.`);
        if (!validAgentName(agent.name))
            throw new Error(`Session ${name} has an invalid agent name: ${String(agent.name ?? '?')}`);
        if (seen.has(agent.name))
            throw new Error(`Session ${name} lists agent ${agent.name} more than once.`);
        seen.add(agent.name);
        if (!agent.settings || typeof agent.settings !== 'object' || Array.isArray(agent.settings))
            throw new Error(`Session ${name} has invalid settings for agent ${agent.name}.`);
        if (!agent.settings.profile || typeof agent.settings.profile !== 'object' || Array.isArray(agent.settings.profile))
            throw new Error(`Session ${name} has an invalid profile for agent ${agent.name}.`);
        if (!validAgentName(agent.settings.profile.name) || agent.settings.profile.name !== agent.name)
            throw new Error(`Session ${name} has a profile name that does not match agent ${agent.name}.`);
        const saved = path.join(dir, 'bots', agent.name);
        const savedStat = lstatOrNull(saved);
        if (!savedStat || !savedStat.isDirectory()) {
            throw new Error(`Session ${name} has no saved folder for agent ${agent.name}.`);
        }
        validateTree(saved);
    }
    const conversations = path.join(dir, 'conversations.json');
    const convStat = lstatOrNull(conversations);
    if (convStat) {
        if (convStat.isSymbolicLink()) throw new Error(`Refusing to follow symbolic link: ${conversations}`);
        if (!convStat.isFile()) throw new Error(`Session ${name} has an invalid conversations file.`);
        accessSync(conversations, fsConstants.R_OK);
        const parsed = JSON.parse(readFileSync(conversations, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
            throw new Error(`Session ${name} has an invalid conversations file.`);
    }
    const firehose = path.join(dir, 'firehose.jsonl');
    const firehoseStat = lstatOrNull(firehose);
    if (firehoseStat) {
        if (firehoseStat.isSymbolicLink()) throw new Error(`Refusing to follow symbolic link: ${firehose}`);
        if (!firehoseStat.isFile()) throw new Error(`Session ${name} has an invalid firehose file.`);
        accessSync(firehose, fsConstants.R_OK);
    }
    for (const agent of session.agents) agentDir(dirs.bots, agent.name); // a working folder that is a link is refused
    return session;
}

/** The conversations a session was saved with, without loading it: {group: [messages]}. */
export function readConversations(name) {
    readSession(name);
    const file = path.join(sessionDir(name), 'conversations.json');
    if (lstatOrNull(file)?.isSymbolicLink()) throw new Error(`Refusing to follow symbolic link: ${file}`);
    try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; }
}

/** Every session, newest first: [{name, saved, world, agents: [names]}]. */
export function listSessions() {
    if (!existsSync(dirs.sessions)) return [];
    const sessions = [];
    for (const name of readdirSync(dirs.sessions)) {
        try {
            const session = readSession(name, false);
            if (session && Array.isArray(session.agents)) {
                sessions.push({ name, saved: session.saved, world: session.world, agents: session.agents.map(agent => agent?.name) });
            }
        } catch { /* not a session, or one that can not be read */ }
    }
    return sessions.sort((a, b) => b.saved - a.saved);
}

/**
 * The session whose name is this one in another case (Run for run), or null. Folders on Windows and macOS don't
 * tell case apart, so there the two would be one folder: a name is taken whatever its case, everywhere.
 */
export function caseTwin(name) {
    let names;
    try { names = readdirSync(dirs.sessions); } catch { return null; }
    if (names.includes(name)) return null;
    const lower = String(name).toLowerCase();
    return names.find(other => other.toLowerCase() === lower) ?? null;
}

/** The name a copy of a session gets: the name with a count after it, the first that is free in any case. run, run_2, run_3. */
export function nextCopyName(name) {
    const stem = name.replace(/_\d+$/, '');
    for (let count = 2; ; count++) {
        const suffix = `_${count}`;
        const copy = `${stem.slice(0, Math.max(0, MAX_SESSION_NAME_LENGTH - suffix.length))}${suffix}`;
        if (!validName(copy)) continue;
        if (!lstatOrNull(path.join(dirs.sessions, copy)) && !caseTwin(copy)) return copy;
    }
}

/** Copies a whole session under another name. The copy gets a fresh firehose id: its log can diverge from the source. */
export function copySession(from, to) {
    validateSession(from);
    if (!validName(to)) throw new Error('A name is letters, digits, _ . and -, starting with a letter or digit.');
    if (lstatOrNull(sessionDir(to))) throw new Error(`Session ${to} already exists.`);
    syncDir(sessionDir(from), sessionDir(to));
    const file = path.join(sessionDir(to), 'session.json');
    const copied = JSON.parse(readFileSync(file, 'utf8'));
    writeJson(file, { ...copied, name: to, copied_from: from, firehose_id: randomUUID() });
    return to;
}

/** Deletes a saved session: for taking back a copy that a load made and then could not use. */
export function removeSession(name) {
    rmSync(sessionDir(name), { recursive: true, force: true });
}

/** How many set-aside folders of each agent are kept, of each kind (`replaced`, `removed`): the newest. */
export const KEEP_SET_ASIDE = 3;

/**
 * Moves the working folders of these agents aside, whole (see moveAside), so that what they held is kept and
 * the names are free. Returns [{name, aside}] for each one there was. Each is added to `set_aside` as it is
 * moved, so a caller that passes its own list knows what was moved even when a later one throws. Of an agent's
 * folders set aside with this label, only the newest KEEP_SET_ASIDE are kept: a session loaded again and again
 * does not leave a full copy of its folders each time.
 */
export function setAsideAgents(names, label, set_aside = []) {
    for (const name of names) {
        const working = agentDir(dirs.bots, name);
        if (!lstatOrNull(working)) continue;
        set_aside.push({ name, aside: moveAside(working, label) });
        pruneSetAside(name, label);
    }
    return set_aside;
}

// Deletes all but the newest KEEP_SET_ASIDE of `bots/<name>.<label>-<time>`. One that can't be deleted is left:
// it takes room, and nothing else.
function pruneSetAside(name, label) {
    const prefix = `${name}.${label}-`;
    const time = entry => Number(entry.slice(prefix.length));
    const older = readdirSync(dirs.bots)
        .filter(entry => entry.startsWith(prefix) && /^\d+$/.test(entry.slice(prefix.length)))
        .sort((a, b) => time(b) - time(a))
        .slice(KEEP_SET_ASIDE);
    for (const entry of older) {
        try { rmSync(path.join(dirs.bots, entry), { recursive: true, force: true }); }
        catch (err) { console.error(`Could not delete the old folder ${entry}: ${err.message}`); }
    }
}

/**
 * Puts a session's agents back in the working copy: each one's folder becomes a copy of what was saved. What a
 * folder held before is set aside, not deleted. The working folders of agents that are not in the session are
 * not touched. Nothing may be running in the session's folders.
 * Returns {session, conversations, set_aside}: set_aside is [{name, aside}], where each replaced folder went.
 */
export function restoreSession(name) {
    const session = validateSession(name);
    const dir = sessionDir(name);
    const set_aside = setAsideAgents(session.agents.map(agent => agent.name), 'replaced');
    for (const agent of session.agents) {
        syncDir(agentDir(path.join(dir, 'bots'), agent.name), agentDir(dirs.bots, agent.name));
    }
    let conversations = {};
    const convFile = path.join(dir, 'conversations.json');
    if (lstatOrNull(convFile)) conversations = JSON.parse(readFileSync(convFile, 'utf8'));
    return { session, conversations, set_aside };
}
