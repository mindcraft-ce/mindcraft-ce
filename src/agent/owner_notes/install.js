// The owner's notes: text files the person who runs the bots writes for them, in the standing instructions of every
// model that decides or acts. A server's rules and commands, what belongs to whom, how the owner likes things done.
//
// They are files and not a setting, so that a note can be as long as it needs to be, one can be kept for each server,
// and each can be changed on its own while the bot plays. The text is the same from one request to the next until a file
// changes, so a provider can go on reusing the start of a request (docs/prompt-caching.md).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { defineModule, runAlone } from '../framework/index.js';
import { INSTRUCTIONS } from '../../models/points.js';

// Every request carries the notes, so their length is paid for each time. About 1,500 tokens.
export const MAX_CHARS = 6000;

// Whoever decides or acts. The RP role only puts a message that is already written in the bot's voice.
const ROLES = new Set(['brain', 'task', 'conversation', 'coding']);

/** The owner's notes, as a module of the agent (docs/framework.md). */
export const ownerNotes = defineModule({
    name: 'owner_notes',
    about: 'Notes from the owner of the bots, in every model\'s instructions',
    enabled: config => config.owner_notes === true,
    settings: ['owner_notes'],
    setup,
});

/**
 * Sets it up on an agent by hand: a test, a live scene.
 * @param {object} agent
 * @param {object} [options] - `dir`, the folder that stands for bots/; `warn`, told of notes the bot doesn't get
 *   whole; and `config`, the settings to go by
 */
export const installOwnerNotes = (agent, options) => runAlone(ownerNotes, agent, options);

function setup(ctx) {
    const { dir = './bots', warn = console.warn } = ctx.options;
    const { host, port } = ctx.config;
    // From what holds everywhere to what is this bot's alone, so the more particular note is read last.
    const folders = [
        path.join(dir, 'notes'),
        ...(host ? [path.join(dir, 'notes', folderName(host)), path.join(dir, 'notes', folderName(`${host}_${port}`))] : []),
        path.join(dir, ctx.agent.name, 'notes'),
    ];
    // A bot's folder is bots/<its name>. Some disks don't tell capitals apart, so neither does this.
    if (ctx.agent.name.toLowerCase() === 'notes')
        warn('This bot is named "notes", so its folder is also the one with every bot\'s notes, and loading a session it is saved in replaces them. Give it another name.');
    const notes = notesReader(folders, warn);
    ctx.intercept(INSTRUCTIONS, 'notes', (next, text, role) => {
        const written = ROLES.has(role) ? notes() : '';
        // The heading says whose words these are and how far they go, since a server's rules can be at odds with what
        // someone in chat asks for. The tags say where they end, since a request goes on after them with words of its own.
        return next(written ? `${text}\nNotes from the owner of this bot. Follow them unless a player's safety is at stake:\n<owner_notes>\n${written}\n</owner_notes>` : text, role);
    });
}

// An address can hold what a folder's name can't on every system, such as the colons of IPv6.
const folderName = address => String(address).replace(/[^\w.-]/g, '_');

/**
 * Answers what the `.md` files of the folders say, folder by folder and by name in each. It asks the disk at every
 * request whether a file came, went or changed, which is quick, and reads them only then.
 */
function notesReader(folders, warn) {
    let key = null, text = '', told = [];
    return () => {
        const unread = [], tooLong = [];
        const files = folders.map(folder => notesIn(folder, unread));
        const now = files.flat().map(file => `${file}:${changedAt(file)}`).join('|');
        if (now === key) return text;
        text = withinLimit(files.map(inFolder => inFolder.map(file => ({ file, text: read(file, unread) }))), tooLong);
        // What keeps a file from being read, its permissions for one, can be put right without the file's time changing.
        // So a reading that missed something is not kept, and the next request tries again.
        key = unread.length ? null : now;
        // The owner hears of each trouble once, however many requests it lasts for.
        const troubles = [...unread, ...tooLong];
        for (const trouble of troubles) if (!told.includes(trouble)) warn(trouble);
        told = troubles;
        return text;
    };
}

const BETWEEN = '\n\n';

/**
 * The notes of all folders as one text of at most MAX_CHARS. The bot's own notes get their room first, then its
 * server's, then everyone's: the more particular a note is, the less likely the bot is to learn it any other way.
 * @param {{file: string, text: string}[][]} folders - from the most general to the most particular
 * @param {string[]} tooLong - gets a line for the owner when something had to go
 */
function withinLimit(folders, tooLong) {
    let room = MAX_CHARS;
    const short = [];
    const fitted = [...folders].reverse().map(notes => notes.map(({ file, text }) => {
        const part = fit(text, room);
        if (part !== text) short.push(part ? `${file} (its beginning is told)` : file);
        if (part) room -= part.length + BETWEEN.length;
        return part;
    }));
    if (short.length) tooLong.push(`The owner's notes are longer than the ${MAX_CHARS} characters a bot is told. Left out or cut short: ${short.join(', ')}.`);
    return fitted.reverse().flat().filter(Boolean).join(BETWEEN);
}

// As much of a note as there is room for, in whole lines: half a rule can say the opposite of the whole one.
function fit(text, room) {
    if (text.length <= room) return text;
    const line = text.lastIndexOf('\n', room);
    if (line > 0) return text.slice(0, line).trimEnd();
    // One line longer than all the room there is. A character outside the basic plane, such as an emoji, is two units of
    // a string, and a provider can refuse a request that holds one without the other.
    return room === MAX_CHARS ? text.slice(0, room).replace(/[\uD800-\uDBFF]$/, '') : '';
}

// Most bots have no notes, or not in each folder, and a file can go between the look and the read. So what isn't there
// reads as nothing. What is there and can't be read is told to the owner, who would think the bot knows it. Neither may
// cost the bot its answer.
function attempt(look, nothing, what, unread) {
    try { return look(); } catch (error) {
        if (error.code !== 'ENOENT') unread.push(`The owner's notes in ${what} can't be read: ${error.message}`);
        return nothing;
    }
}
const notesIn = (folder, unread) => attempt(() => readdirSync(folder).filter(name => name.endsWith('.md')).sort().map(name => path.join(folder, name)), [], folder, unread);
const read = (file, unread) => attempt(() => readFileSync(file, 'utf8').trim(), '', file, unread);
function changedAt(file) { try { return statSync(file).mtimeMs; } catch { return 0; } }
