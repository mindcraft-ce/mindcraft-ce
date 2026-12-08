// SPDX-License-Identifier: CC0-1.0
// Which files of this repository a source file imports, for the tests that keep modules apart.
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * @param {string} file - a source file, as a path from the repository's root
 * @returns {string[]} the files it imports by a relative path, as paths from the repository's root
 */
export function localImportsOf(file) {
    const found = [];
    for (const match of readFileSync(file, 'utf8').matchAll(/(?:from|import)\s+['"](\.{1,2}\/[^'"]+)['"]/g))
        found.push(path.posix.join(path.posix.dirname(file), match[1]));
    return found;
}
