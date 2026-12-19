import { openSync, writeSync, readSync, closeSync, mkdirSync, copyFileSync, existsSync, fstatSync, ftruncateSync, lstatSync } from 'fs';
import { open as openFile } from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';

// The firehose: everything the agents say, in the order they said it, one JSON object a line:
//   {"n": 0, "time": 1764547200000, "from": "andy", "text": "On my way."}
// The MindServer writes it to a file in the bots folder. It starts again when the MindServer does, unless a
// session is loaded, which carries on the log it was saved with.
//
// A line is only ever added at the end, so writing costs the same however long the file is. Where each line
// starts is remembered (one number an event), so any stretch of the log is read with one small read of just those
// bytes. A search reads a bounded stretch per request (see pageOf), and a saved log is read whole once, when it
// is first opened, without blocking.

let fd = null;
let file = null;
let id = null; // which log this is: a save of the same log is brought up to date by adding to it
let size = 0;
const offsets = []; // offsets[n] is the byte event n starts at
const senders = new Set();

function open(to, flags) {
    if (fd !== null) closeSync(fd);
    mkdirSync(path.dirname(to), { recursive: true });
    fd = openSync(to, flags);
    file = to;
    size = 0;
    offsets.length = 0;
    senders.clear();
}

/** Starts a new log in a file, over what is there. */
export function startFirehose(to = './bots/firehose.jsonl') {
    open(to, 'w+');
    id = randomUUID();
}

/**
 * Carries on a saved log: the file becomes a copy of the saved one, and new events are added after its last.
 * `log_id` is the id the log was saved with. With no saved log there, a new one is started.
 */
export function resumeFirehose(to, saved, log_id = null) {
    if (!saved || !existsSync(saved)) { startFirehose(to); return; }
    if (lstatSync(saved).isSymbolicLink()) throw new Error(`Refusing to follow symbolic link: ${saved}`);
    if (fd !== null) { closeSync(fd); fd = null; }
    mkdirSync(path.dirname(to), { recursive: true });
    copyFileSync(saved, to);
    open(to, 'r+');
    id = log_id ?? randomUUID();
    size = indexLog(fd, offsets, senders); // a last line with no end is written over
    if (fstatSync(fd).size !== size) ftruncateSync(fd, size);
}

function parseEvent(text) {
    try {
        const value = JSON.parse(text);
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
        return value;
    } catch { return null; }
}

/**
 * Notes where a log's lines start and who is in it, from its bytes fed in order, a chunk at a time. done()
 * returns the byte its last whole line ends at.
 */
function lineIndexer(offsets, senders) {
    let line_start = 0, rest = Buffer.alloc(0);
    return {
        feed(bytes) {
            const chunk = Buffer.concat([rest, bytes]);
            let from = 0;
            for (let end = chunk.indexOf(10, from); end >= 0; end = chunk.indexOf(10, from)) {
                const parsed = parseEvent(chunk.toString('utf8', from, end));
                if (parsed) {
                    senders.add(String(parsed.from ?? ''));
                    offsets.push(line_start);
                }
                line_start += end + 1 - from;
                from = end + 1;
            }
            rest = chunk.subarray(from);
        },
        done: () => line_start,
    };
}

const INDEX_CHUNK = 1 << 20;

/** One pass over a log for where its lines start and who is in it. Returns the byte its last whole line ends at. */
function indexLog(fd, offsets, senders) {
    const total = fstatSync(fd).size;
    const buffer = Buffer.alloc(INDEX_CHUNK);
    const indexer = lineIndexer(offsets, senders);
    for (let at = 0; at < total;) {
        const read = readSync(fd, buffer, 0, buffer.length, at);
        if (read <= 0) break;
        indexer.feed(buffer.subarray(0, read));
        at += read;
    }
    return indexer.done();
}

/** indexLog of an open FileHandle, a chunk at a time, letting the MindServer get on with other work between them. */
async function indexLogAsync(handle, offsets, senders) {
    const { size: total } = await handle.stat();
    const buffer = Buffer.alloc(INDEX_CHUNK);
    const indexer = lineIndexer(offsets, senders);
    for (let at = 0; at < total;) {
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, at);
        if (bytesRead <= 0) break;
        indexer.feed(buffer.subarray(0, bytesRead));
        at += bytesRead;
        await new Promise(resolve => setImmediate(resolve));
    }
    return indexer.done();
}

/** The file the log is in, the id of the log, and how many events it has. */
export const firehoseInfo = () => ({ file, id, count: offsets.length });

/** Adds an event to the end of the log and returns it. */
export function logEvent(from, text) {
    if (fd === null) startFirehose();
    const event = { n: offsets.length, time: Date.now(), from: String(from), text: String(text ?? '') };
    const line = Buffer.from(JSON.stringify(event) + '\n');
    let written = 0;
    while (written < line.length) {
        const count = writeSync(fd, line, written, line.length - written, size + written);
        if (!(count > 0)) throw new Error('Firehose write failed.');
        written += count;
    }
    offsets.push(size);
    size += line.length;
    senders.add(event.from);
    return event;
}

/** Events start to end (end not included) of a log {fd, offsets, size}, read from its file. */
function readEvents(log, start, end) {
    const { fd, offsets, size } = log;
    start = Math.max(0, start);
    end = Math.min(offsets.length, end);
    if (fd === null || end <= start) return [];
    const from = offsets[start], to = end < offsets.length ? offsets[end] : size;
    const buffer = Buffer.alloc(Math.max(0, to - from));
    if (buffer.length) readSync(fd, buffer, 0, buffer.length, from);
    // numbered by where they are in this file, whatever number they were written with
    const events = [];
    const lines = buffer.toString('utf8').split('\n');
    let n = start;
    for (const line of lines) {
        if (!line) continue;
        const parsed = parseEvent(line);
        if (!parsed) continue;
        events.push({
            ...parsed,
            from: String(parsed.from ?? ''),
            text: typeof parsed.text === 'string' ? parsed.text : String(parsed.text ?? ''),
            n: n++,
        });
    }
    return events;
}

/**
 * A page of the log, going back from an event: the last `limit` events before `before` (the end of the log if
 * it is not given) that are from one of `from` (anyone if empty) and have `text` in them (any case).
 * Returns {events, next, total, senders, partial}: the events oldest first, and `next` to pass as `before` for the
 * page before this one, 0 when the start of the log has been reached. A filtered page reads so far back at most:
 * `partial` says it stopped there with fewer events than `limit`, and that asking from `next` finds more, if any.
 */
export function firehosePage(options = {}) {
    return pageOf({ fd, offsets, size, senders }, options);
}

// saved logs that were asked for: where their lines start, kept until the file changes. The few last asked for
const saved_logs = new Map();
// saved logs being read for the first time: requests that come meanwhile wait for the same read
const indexing = new Map(); // file -> {mtime, bytes, done: Promise}

/**
 * A page of a log that is not the one being written, like a session's saved one: the same as firehosePage, of
 * the file. Nothing follows such a log: its events are as they were when it was saved. Resolves once the page is
 * read; a log asked for the first time is read whole first, a chunk at a time.
 */
export async function savedFirehosePage(saved, options = {}) {
    if (!existsSync(saved)) return { events: [], next: 0, total: 0, senders: [] };
    if (lstatSync(saved).isSymbolicLink()) throw new Error(`Refusing to follow symbolic link: ${saved}`);
    // the file is open only for as long as the page takes: a save may write it over at any time
    const handle = await openFile(saved, 'r');
    try {
        const { mtimeMs: mtime, size: bytes } = await handle.stat();
        let log = saved_logs.get(saved);
        if (!log || log.mtime !== mtime || log.bytes !== bytes) {
            let pending = indexing.get(saved);
            if (!pending || pending.mtime !== mtime || pending.bytes !== bytes) {
                const fresh = { offsets: [], senders: new Set(), mtime, bytes };
                pending = {
                    mtime, bytes,
                    done: indexLogAsync(handle, fresh.offsets, fresh.senders).then(size => ({ ...fresh, size })),
                };
                indexing.set(saved, pending);
                pending.done.finally(() => { if (indexing.get(saved) === pending) indexing.delete(saved); }).catch(() => {});
            }
            log = await pending.done;
            saved_logs.delete(saved);
            saved_logs.set(saved, log);
            while (saved_logs.size > 4) saved_logs.delete(saved_logs.keys().next().value);
        }
        return pageOf({ ...log, fd: handle.fd }, options);
    } finally { await handle.close(); }
}

/** Closes the working log. For tests and shutdown; the next log or event opens a file again. */
export function closeFirehose() {
    if (fd !== null) closeSync(fd);
    fd = null;
    file = null;
    id = null;
    size = 0;
    offsets.length = 0;
    senders.clear();
    saved_logs.clear();
    indexing.clear();
}

/**
 * How many events a filtered page reads at most. A search with few or no matches stops there and answers with
 * what it has, and with `next` where to carry on from, instead of reading the whole log in one go while the
 * MindServer can do nothing else.
 */
const MAX_SCAN = 20000;

/**
 * A page of a log {fd, offsets, size, senders}: see firehosePage. `partial` is true when a filtered page was cut
 * short by MAX_SCAN before it was full and before the start of the log: asking again from `next` carries on.
 */
function pageOf(log, { before, limit = 200, from = [], text = '' } = {}) {
    const { offsets, senders } = log;
    const total = offsets.length;
    limit = Math.max(1, Math.min(1000, Math.floor(limit) || 200));
    let end = Math.max(0, Math.min(total, Number.isInteger(before) ? before : total));
    const wanted = Array.isArray(from) && from.length ? new Set(from) : null;
    const needle = String(text ?? '').toLowerCase();
    const filtered = wanted || needle;
    const found = [];
    let scanned = 0;
    // without a filter this is one read. with one, the log is read backwards a stretch at a time until the page is
    // full, or MAX_SCAN events have been read
    while (end > 0 && found.length < limit && scanned < MAX_SCAN) {
        const start = Math.max(0, end - (filtered ? Math.min(2000, MAX_SCAN - scanned) : limit - found.length));
        scanned += end - start;
        const events = readEvents(log, start, end);
        for (let i = events.length - 1; i >= 0 && found.length < limit; i--) {
            const event = events[i];
            end = event.n;
            if (wanted && !wanted.has(String(event.from ?? ''))) continue;
            if (needle && !String(event.text ?? '').toLowerCase().includes(needle)) continue;
            found.push(event);
        }
        if (!events.length) break;
    }
    const partial = !!filtered && found.length < limit && end > 0;
    return { events: found.reverse(), next: end, total, senders: [...senders].sort(), partial };
}
