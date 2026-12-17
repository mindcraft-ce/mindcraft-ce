// Keeps world memory a module that stands by itself, both ways.
//
// Memory imports its own files, the modules it is built on (perception, the edition seam, the per-world scope) and
// the few files it plugs into, and nothing else, so it can be turned on or left off without the rest of the bot
// noticing. Code outside it uses it only through its public files, so that the rest of the folder can change
// without breaking anyone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { localImportsOf } from '../helpers/local_imports.js';

const DIR = 'src/agent/memory/';

// What memory is built on, by folder: its own files, the kernel it attaches through, and the three under it.
const BUILT_ON = ['src/agent/memory/', 'src/agent/framework/', 'src/agent/perception/', 'src/agent/edition/', 'src/agent/scope/'];
// The files it plugs into: the settings, the bot's openBlock (a pipeline it observes), the result the model reads
// (a pipeline it adds its notes in), the commands (a registry it adds its own to), and Cartography's commands and
// its overworld check (a spot asked of !recall goes on to !mapRecall). Nothing of fair play: the rules of sight in force are asked for at a slot.
const CE_FILES = ['src/agent/settings.js', 'src/agent/body/points.js', 'src/agent/turn/points.js', 'src/agent/turn/result.js',
    'src/agent/commands/points.js', 'src/agent/commands/topography.js', 'src/agent/topography/service.js'];
// What code outside memory may import of it: its index, the slot it answers, and the two files about blocks.
const PUBLIC = ['src/agent/memory/index.js', 'src/agent/memory/points.js', 'src/agent/memory/kinds.js', 'src/agent/memory/block_state.js'];

/** Every JavaScript file under a folder, as paths from the repository's root. */
function sourcesUnder(dir) {
    return readdirSync(dir, { recursive: true }).filter(name => name.endsWith('.js')).map(name => path.posix.join(dir, name.split(path.sep).join('/')));
}

test('world memory imports only its own files, what it is built on, and the files it plugs into', () => {
    const strays = [];
    for (const file of sourcesUnder(DIR))
        for (const target of localImportsOf(file))
            if (!BUILT_ON.some(prefix => target.startsWith(prefix)) && !CE_FILES.includes(target)) strays.push(`${file} imports ${target}`);
    assert.deepEqual(strays, [], 'hand memory what it needs instead of importing it:\n' + strays.join('\n'));
});

test('code outside world memory imports only its public files', () => {
    const strays = [];
    for (const file of sourcesUnder('src')) {
        if (file.startsWith(DIR)) continue;
        for (const target of localImportsOf(file))
            if (target.startsWith(DIR) && !PUBLIC.includes(target)) strays.push(`${file} imports ${target}`);
    }
    assert.deepEqual(strays, [], 'export it from memory/index.js and import it from there:\n' + strays.join('\n'));
});

test('the public files that only know about blocks import nothing that runs', () => {
    for (const file of ['src/agent/memory/kinds.js', 'src/agent/memory/block_state.js'])
        for (const target of localImportsOf(file))
            assert.ok(target.startsWith('src/agent/edition/'), `${file} imports ${target}: code memory loads imports this file too`);
});
