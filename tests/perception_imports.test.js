// SPDX-License-Identifier: CC0-1.0
// Keeps perception a module that stands by itself: it may import its own files and the edition seam, and
// nothing else of this repository. What the bot remembers, and the rules to see under, are handed to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { localImportsOf } from './helpers/local_imports.js';

const DIR = 'src/agent/perception';
const MAY_IMPORT = ['src/agent/perception/', 'src/agent/edition/'];

test('perception imports only its own files and the edition seam', () => {
    const strays = [];
    for (const name of readdirSync(DIR)) {
        if (!name.endsWith('.js')) continue;
        const file = path.posix.join(DIR, name);
        for (const target of localImportsOf(file))
            if (!MAY_IMPORT.some(prefix => target.startsWith(prefix))) strays.push(`${file} imports ${target}`);
    }
    assert.deepEqual(strays, [], 'hand perception what it needs instead of importing it:\n' + strays.join('\n'));
});
