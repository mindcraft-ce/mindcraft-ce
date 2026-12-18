// File helpers for what the bot keeps per world: where one world's files live (world memory's layers), and
// reading and writing them so that a crash or a damaged file never costs more than that one file. They stand by
// themselves, for any module that keeps files per world.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The folder for one scope (world and dimension). Each scope has its own files, so two worlds
 * never mix. The scope is hashed into the name so that any string makes a safe folder.
 */
export function scopeDir(baseDir, scope) {
    const slug = String(scope).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60);
    const hash = createHash('sha1').update(String(scope)).digest('hex').slice(0, 10);
    return path.join(baseDir, `${slug}-${hash}`);
}

/** Writes a file through a temporary one and a rename, so a crash never leaves half a file behind. */
export function writeFileAtomic(file, data) {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
    writeFileSync(tmp, data);
    renameSync(tmp, file);
}

/**
 * Writes what `build` returns as JSON, atomically. With `timing`, also notes on it the milliseconds spent
 * turning it into text (`buildMs`) and writing that (`writeMs`), and the text's size (`bytes`).
 * @returns {string} the file
 */
export function writeJsonFile(file, build, { timing = null, clock = () => performance.now() } = {}) {
    const start = timing ? clock() : 0;
    const text = JSON.stringify(build());
    const built = timing ? clock() : 0;
    writeFileAtomic(file, text);
    if (timing) Object.assign(timing, { buildMs: built - start, writeMs: clock() - built, bytes: Buffer.byteLength(text) });
    return file;
}

/**
 * Moves a file or a folder out of the way, whole, to a name beside it: `<name>.<label>-<time>`. Nothing is
 * deleted, and a rename stays on the same disk, so it costs the same however big it is. Throws if it can't be
 * moved. Returns where it is now.
 */
export function moveAside(file, label) {
    const aside = `${file}.${label}-${Date.now()}`;
    renameSync(file, aside);
    return aside;
}

/** Moves a file that can't be used out of the way, keeping it for inspection. */
export function setAside(file, reason, warn = console.warn) {
    let aside = `${file}.damaged-${Date.now()}`;
    try { aside = moveAside(file, 'damaged'); } catch { /* leave it; the caller starts empty either way */ }
    warn(`Memory file ${path.basename(file)} could not be used (${reason}); kept as ${path.basename(aside)}.`);
}

/**
 * Reads a JSON file. A missing file is null. A damaged one, or one `check` rejects (it returns a reason),
 * is set aside and also reads as null: what it held then starts empty instead of stopping the bot.
 */
export function readJsonFile(file, { check = null, warn = console.warn } = {}) {
    if (!existsSync(file)) return null;
    try {
        const data = JSON.parse(readFileSync(file, 'utf8'));
        const problem = check ? check(data) : null;
        if (problem) throw new Error(problem);
        return data;
    } catch (error) {
        setAside(file, error.message, warn);
        return null;
    }
}
