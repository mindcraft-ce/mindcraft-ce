import { readdirSync, lstatSync, readFileSync } from 'fs';
import path from 'path';

// A bot's whole history, read from its folder as the agent leaves it (see src/agent/history.js):
//
//   histories/<when>.json   one file for each time the agent's process ran: the turns that left its context, in order
//   memory.json             the turns still in its context, and its memory
//
// One after another, the files in the order they were written and then memory.json's turns, they are every turn
// the bot has had. A turn is {role, content} and, since turns are stored with it, the time it was added.
// Nothing here writes. A file is read again only when it has changed.
//
// How many turns each file has is kept, for every file read: the page asks how many turns every bot has had on
// each request. The turns themselves are kept only for the last few files read, the ones a page is shown from.

const counts = new Map(); // file -> {key, count}
const MAX_COUNTS = 10000;
const turns_cache = new Map(); // file -> {key, turns}, the most recently read last
const MAX_TURN_FILES = 8;

function lstatOrNull(file) {
    try { return lstatSync(file); } catch { return null; }
}

/** A history file's key: what changes when it is written. Null when it is not a regular file. */
function keyOf(file) {
    const stat = lstatOrNull(file);
    // Never follow a symlink out of the bot's folder: a history is only a regular file there.
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) return null;
    return `${stat.size}:${stat.mtimeMs}`;
}

function remember(map, file, value, max) {
    map.delete(file);
    map.set(file, value);
    while (map.size > max) map.delete(map.keys().next().value);
}

/** Reads the turns in a history file, and notes how many there are. */
function readTurns(file, key) {
    let turns = [];
    try {
        const data = JSON.parse(readFileSync(file, 'utf8'));
        turns = Array.isArray(data) ? data : Array.isArray(data?.turns) ? data.turns : [];
    } catch { /* being written, or not a history: as good as empty until it changes */ }
    remember(counts, file, { key, count: turns.length }, MAX_COUNTS);
    return turns;
}

/** The turns in a history file, read from it unless it is one of the last few read and has not changed since. */
function turnsOf(file) {
    const key = keyOf(file);
    if (key === null) return [];
    const have = turns_cache.get(file);
    if (have?.key === key) return have.turns;
    const turns = readTurns(file, key);
    remember(turns_cache, file, { key, turns }, MAX_TURN_FILES);
    return turns;
}

/** How many turns a history file has, read from it only when it has changed. */
function countOf(file) {
    const key = keyOf(file);
    if (key === null) return 0;
    const have = counts.get(file);
    if (have?.key === key) return have.count;
    return readTurns(file, key).length;
}

/** How many parsed turns are held in memory now. For tests. */
export function cachedTurnCount() {
    let total = 0;
    for (const { turns } of turns_cache.values()) total += turns.length;
    return total;
}

/**
 * When a history file was started, from its name. Current files use an ISO timestamp with - for : and .
 * (2026-12-17T19-56-20-123Z.json). Older files used the machine's locale, like 12-1-2026_6-11-50PM.json or
 * 17-12-2026_18-11-50.json. Null when the name is not of a known shape.
 */
function startedAt(name) {
    let m = name.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-(\d{1,3}))?Z\.json$/);
    if (m) {
        const millis = m[7] ? Number(m[7].padEnd(3, '0')) : 0;
        const time = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), millis);
        return Number.isFinite(time) ? time : null;
    }
    m = name.match(/^(\d{1,2})-(\d{1,2})-(\d{4})_(\d{1,2})-(\d{2})-(\d{2})\s*([AP]M)?\.json$/i);
    if (!m) return null;
    const first = Number(m[1]), second = Number(m[2]), year = Number(m[3]);
    let hour = Number(m[4]);
    const minute = Number(m[5]), secondPart = Number(m[6]);
    let month, day;
    if (m[7]) {
        // 12-hour locales wrote month-day-year, with an hour of 1..12 and AM/PM.
        if (hour < 1 || hour > 12) return null;
        month = first; day = second;
        hour = (hour % 12) + (m[7].toUpperCase() === 'PM' ? 12 : 0);
    } else {
        // 24-hour locales did not write AM/PM; an unmistakably day-first date (17-12-2026) is read that
        // way, while ambiguous old month-day-year names keep their previous meaning.
        if (hour > 23) return null;
        if (first > 12 && second <= 12) { day = first; month = second; }
        else { month = first; day = second; }
    }
    if (month < 1 || month > 12 || day < 1 || day > 31 || minute > 59 || secondPart > 59) return null;
    const date = new Date(year, month - 1, day, hour, minute, secondPart);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
    const time = date.getTime();
    return Number.isFinite(time) ? time : null;
}

/**
 * The parts of a bot's history in order: [{file, count, started, live}], the last being what is in its context
 * now. Only their counts are read: the turns of a part are read when they are wanted (turnsOf).
 */
function parts(folder) {
    const out = [];
    const folderStat = lstatOrNull(folder);
    if (folderStat?.isSymbolicLink() || (folderStat && !folderStat.isDirectory())) return out;
    const dir = path.join(folder, 'histories');
    const dirStat = lstatOrNull(dir);
    if (dirStat?.isDirectory() && !dirStat.isSymbolicLink()) {
        const files = readdirSync(dir).filter(name => name.endsWith('.json')).map(name => {
            let written = 0;
            try {
                const stat = lstatSync(path.join(dir, name));
                if (!stat.isSymbolicLink() && stat.isFile()) written = stat.mtimeMs;
            } catch { /* gone since it was listed */ }
            return { name, written };
        }).sort((a, b) => a.written - b.written || a.name.localeCompare(b.name)); // a run's file is done before the next is begun
        for (const { name } of files) {
            const file = path.join(dir, name);
            out.push({ file, count: countOf(file), started: startedAt(name), live: false });
        }
    }
    const memory = path.join(folder, 'memory.json');
    out.push({ file: memory, count: countOf(memory), started: null, live: true });
    return out;
}

/** How many turns a bot has had. */
export function historyLength(folder) {
    return parts(folder).reduce((sum, part) => sum + part.count, 0);
}

/**
 * A page of a bot's history, going back from a turn.
 *   before  the turn to end before: the newest when not given
 *   limit   how many turns, 100 if not given and 500 at most
 * Returns {turns: [{n, role, content, time, live, opens}], next, total}. n counts a bot's turns from 0, time is null
 * for a turn stored before turns had one, and live says it is still in the bot's context. opens is on the first
 * turn of a history file: when that file was started, or 0 where its name does not say. next is what to pass as
 * `before` for the page before this one, and 0 at the start.
 */
export function historyPage(folder, { before, limit } = {}) {
    const list = parts(folder);
    const total = list.reduce((sum, part) => sum + part.count, 0);
    const end = Math.min(total, Number.isInteger(before) && before >= 0 ? before : total);
    const start = Math.max(0, end - Math.min(500, Math.max(1, Number.isInteger(limit) ? limit : 100)));
    const turns = [];
    let at = 0;
    for (const part of list) {
        // only the files the page has turns from are read
        const part_turns = at + part.count > start && at < end ? turnsOf(part.file) : [];
        for (let i = Math.max(0, start - at); i < part.count && i < part_turns.length && at + i < end; i++) {
            const turn = part_turns[i] ?? {};
            const row = {
                n: at + i,
                role: String(turn.role ?? 'system'),
                content: typeof turn.content === 'string' ? turn.content : JSON.stringify(turn.content ?? ''),
                time: Number.isFinite(turn.time) ? turn.time : null,
                live: part.live,
            };
            if (i === 0 && !part.live) row.opens = part.started ?? 0;
            turns.push(row);
        }
        at += part.count;
    }
    return { turns, next: start, total };
}
