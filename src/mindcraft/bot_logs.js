// What the MindServer keeps of each bot's live log (src/agent/live_log/): the last few hundred lines, in memory, for
// a page opened later and for `node main.js logs`. They outlive the bot's process, and go with the MindServer's.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

const MAX_LINES = 400;
// The most one line may take, whatever the bot's process sent.
const MAX_BYTES = 20000;

/** One bot's lines, oldest first. A line that comes again under its id takes the place of the first. */
export class BotLog {
    constructor(max = MAX_LINES) {
        this.max = max;
        this.lines = new Map();
    }

    /** Keeps a line, and says whether it is one. */
    put(line) {
        if (!line || typeof line !== 'object' || typeof line.id !== 'string' || typeof line.type !== 'string') return false;
        if (JSON.stringify(line).length > MAX_BYTES) return false;
        this.lines.set(line.id, line);
        while (this.lines.size > this.max) this.lines.delete(this.lines.keys().next().value);
        return true;
    }

    list() { return [...this.lines.values()]; }
}

/**
 * A file of text, from the start of a line: the end of it, or with `since` what was added to it, by whole lines.
 * @param {string} file
 * @param {number} [bytes] - the most of it to read
 * @param {number|null} [since] - the `size` of the answer before. More than `bytes` added since comes a part at a time
 * @returns {{text: string, size: number}} the text, and where to read on from: after the last whole line of it. Empty for a
 *   file that is not there
 */
export function endOf(file, bytes = 16000, since = null) {
    let handle;
    try { handle = openSync(file, 'r'); } catch { return { text: '', size: 0 }; }
    try {
        const { size } = fstatSync(handle), on = Number.isInteger(since) && since >= 0;
        // A file shorter than it was has been started over.
        const from = on ? (since <= size ? since : 0) : Math.max(0, size - bytes);
        const buffer = Buffer.alloc(Math.min(bytes, size - from));
        const part = buffer.subarray(0, readSync(handle, buffer, 0, buffer.length, from));
        const lines = part.lastIndexOf('\n') + 1;
        if (!on) {
            const text = part.toString('utf8');
            return { text: from > 0 ? text.slice(text.indexOf('\n') + 1) : text, size: lines || !from ? from + lines : size };
        }
        // A line longer than one read is handed on in pieces.
        const end = lines || (part.length === bytes ? lastCharacter(part) : 0);
        return { text: part.toString('utf8', 0, end), size: from + end };
    } finally { closeSync(handle); }
}

/** Where the last character of some UTF-8 begins: what comes before it is whole. */
function lastCharacter(part) {
    let at = part.length - 1;
    while (at > 0 && (part[at] & 0xC0) === 0x80) at--;
    return at || part.length;
}
