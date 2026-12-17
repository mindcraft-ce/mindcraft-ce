// Applies the patches in this folder after an install (package.json's postinstall), with patch-package.
// Every patch must apply, or the install fails. The one exception is a patch for an optional dependency that
// was left out of the install (npm ci --omit=optional): there is nothing to patch, so it is passed over.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The package a patch file is for, from its name as patch-package writes it: `name+version.patch`, or
 * `@scope+name+version.patch` for a scoped package.
 * @param {string} file
 * @returns {string}
 */
export function patchedPackage(file) {
    const parts = path.basename(file, '.patch').split('+').slice(0, -1);
    return parts[0]?.startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
}

/**
 * Splits the patch files into those to apply and those passed over: a patch is passed over only when its
 * package is an optional dependency and is not installed.
 * @param {string[]} files - the patch files' names
 * @param {string[]} optional - the names of the optional dependencies
 * @param {(name: string) => boolean} installed
 * @returns {{apply: string[], skip: string[]}}
 */
export function choosePatches(files, optional, installed) {
    const apply = [], skip = [];
    for (const file of files) {
        const name = patchedPackage(file);
        (optional.includes(name) && !installed(name) ? skip : apply).push(file);
    }
    return { apply, skip };
}

function main() {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    const patchDir = path.join(root, 'patches');
    const files = readdirSync(patchDir).filter(file => file.endsWith('.patch'));
    const { apply, skip } = choosePatches(files, Object.keys(pkg.optionalDependencies ?? {}),
        name => existsSync(path.join(root, 'node_modules', name, 'package.json')));
    for (const file of skip) console.log(`Skipping ${file}: ${patchedPackage(file)} is optional and not installed.`);

    // With every patch to apply, patch-package reads this folder itself; otherwise it reads a copy of the
    // ones to apply.
    let dir = 'patches';
    if (skip.length) {
        dir = path.join('node_modules', '.patches-to-apply');
        rmSync(path.join(root, dir), { recursive: true, force: true });
        mkdirSync(path.join(root, dir), { recursive: true });
        for (const file of apply) copyFileSync(path.join(patchDir, file), path.join(root, dir, file));
    }
    const require = createRequire(path.join(root, 'package.json'));
    const bin = require.resolve('patch-package/index.js');
    const run = spawnSync(process.execPath, [bin, '--error-on-fail', '--patch-dir', dir], { cwd: root, stdio: 'inherit' });
    if (skip.length) rmSync(path.join(root, dir), { recursive: true, force: true });
    process.exit(run.status ?? 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
