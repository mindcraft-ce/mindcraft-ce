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
 * @param {object} [options] - `dir`, the folder that stands for bots/; `warn`, told when the notes are too long; and
 *   `config`, the settings to go by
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
    const notes = notesReader(folders, warn);
    ctx.intercept(INSTRUCTIONS, 'notes', (next, text, role) => {
        const written = ROLES.has(role) ? notes() : '';
        // The heading says whose words these are and how far they go, since a server's rules can be at odds with what
        // someone in chat asks for.
        return next(written ? `${text}\nNotes from the owner of this bot. Follow them unless a player's safety is at stake:\n${written}` : text, role);
    });
}

// An address can hold what a folder's name can't on every system, such as the colons of IPv6.
const folderName = address => String(address).replace(/[^\w.-]/g, '_');

/**
 * Answers what the `.md` files of the folders say, folder by folder and by name in each. It asks the disk at every
 * request whether a file came, went or changed, which is quick, and reads them only then.
 */
function notesReader(folders, warn) {
    let key = null, text = '';
    return () => {
        const files = folders.flatMap(notesIn);
        const now = files.map(file => `${file}:${changedAt(file)}`).join('|');
        if (now === key) return text;
        key = now;
        const all = files.map(read).filter(Boolean).join('\n\n');
        if (all.length > MAX_CHARS) warn(`The owner's notes are ${all.length} characters long; the bot is told the first ${MAX_CHARS}.`);
        text = all.slice(0, MAX_CHARS);
        return text;
    };
}

// Most bots have no notes, or not in each folder, and a file can go between the look and the read. Neither may cost the
// bot its answer, so what isn't there reads as nothing.
function notesIn(folder) {
    try { return readdirSync(folder).filter(name => name.endsWith('.md')).sort().map(name => path.join(folder, name)); } catch { return []; }
}
function changedAt(file) { try { return statSync(file).mtimeMs; } catch { return 0; } }
function read(file) { try { return readFileSync(file, 'utf8').trim(); } catch { return ''; } }
