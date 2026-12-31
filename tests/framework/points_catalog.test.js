// Every point a module can stand at is in the framework's doc, and nothing is listed there that is gone
// (docs/framework.md, "Every Point").
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SOURCES = ['src/agent', 'src/models'];
const FRAMEWORK = path.join('src/agent', 'framework');
const KINDS = ['slot', 'pipeline', 'registry'];
const DEFINES = /\bdefine(Slot|Pipeline|Registry)\(/;

/** The files that define points: every one under the source that calls a `define...`, the framework's own aside. */
function pointFiles() {
    return SOURCES.flatMap(source => readdirSync(source, { recursive: true })
        .filter(file => file.endsWith('.js')).map(file => path.join(source, file)))
        .filter(file => !file.startsWith(FRAMEWORK + path.sep) && DEFINES.test(readFileSync(file, 'utf8')))
        .sort();
}

/** The points a file defines, as `[exported name, point]`. One it only passes on from another file is that file's. */
async function pointsOf(file) {
    const text = readFileSync(file, 'utf8');
    const module = await import(pathToFileURL(path.resolve(file)).href);
    return Object.entries(module).filter(([name, value]) => KINDS.includes(value?.kind) && text.includes(`export const ${name} =`));
}

/** The table under "Every Point", as `{ file: [names in backticks] }`. */
function catalog() {
    const doc = readFileSync('docs/framework.md', 'utf8');
    const section = doc.slice(doc.indexOf('### Every Point')).split(/\n## /)[0];
    const rows = section.split('\n').filter(line => line.startsWith('| `src/'));
    return Object.fromEntries(rows.map(row => {
        const [, where, what] = row.split('|');
        return [where.trim().replace(/`/g, ''), [...what.matchAll(/`([A-Z][A-Z_]*)`/g)].map(match => match[1])];
    }));
}

test('every point that is defined is listed in the doc under its file, and every one listed is defined', async () => {
    const listed = catalog();
    const files = pointFiles();
    assert.ok(files.length >= 6, `the point files were found: ${files.join(', ')}`);
    assert.deepEqual(Object.keys(listed).sort(), files.map(file => file.split(path.sep).join('/')), 'the files of the table are the files that define points');
    for (const file of files) {
        const defined = (await pointsOf(file)).map(([name]) => name).sort();
        assert.deepEqual([...listed[file.split(path.sep).join('/')]].sort(), defined, `the points of ${file}`);
    }
});

test('no two points share a name, whatever their kinds: a listing tells them apart by it', async () => {
    const seen = new Map();
    for (const file of pointFiles()) for (const [exported, point] of await pointsOf(file)) {
        const key = `${point.kind} ${point.name}`;
        assert.ok(!seen.has(key), `${exported} in ${file} is the ${key} that ${seen.get(key)} is already`);
        seen.set(key, `${exported} in ${file}`);
        assert.equal(exported, point.name.toUpperCase(), `${file} exports the ${key} under its own name in capitals`);
    }
});
