// What may be imported of a module: its `index.js`, its `points.js`, and the files its manifest says it shares
// (docs/framework.md). Everything else in a module's folder is the module's own, for every module on the agent's
// list (src/agent/modules.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineModule } from '../../src/agent/framework/index.js';
import { localImportsOf } from '../helpers/local_imports.js';

/** Every JavaScript file under a folder, as paths from the repository's root. */
function sourcesUnder(dir) {
    return readdirSync(dir, { recursive: true }).filter(name => name.endsWith('.js')).map(name => path.posix.join(dir, name.split(path.sep).join('/')));
}

/** The modules on the agent's list: each one's folder, read off the list's own imports, and its manifest. */
function modulesOnTheList() {
    const list = readFileSync('src/agent/modules.js', 'utf8');
    const folders = [...list.matchAll(/^import \w+ from '\.\/(\w+)\/index\.js';$/gm)].map(([, folder]) => `src/agent/${folder}/`);
    return Promise.all(folders.map(async folder => {
        const { default: manifest } = await import(pathToFileURL(path.resolve(folder, 'index.js')).href);
        return { folder, manifest };
    }));
}

test('the list imports each module by its index.js, which exports the module\'s manifest', async () => {
    const { MODULES } = await import('../../src/agent/modules.js');
    const found = await modulesOnTheList();
    assert.deepEqual(found.map(({ manifest }) => manifest), [...MODULES], 'every module on the list was found by its folder, in order');
});

test('code outside a module imports only its index.js, its points.js, and the files it shares', async () => {
    const modules = await modulesOnTheList();
    const strays = [];
    for (const file of sourcesUnder('src')) {
        for (const target of localImportsOf(file)) {
            const owner = modules.find(({ folder }) => target.startsWith(folder));
            if (!owner || file.startsWith(owner.folder)) continue;
            const inside = target.slice(owner.folder.length);
            if (inside === 'index.js' || inside === 'points.js' || owner.manifest.shares?.includes(inside)) continue;
            strays.push(`${file} imports ${target}`);
        }
    }
    assert.deepEqual(strays, [], 'ask the module at a slot, or have it export this from its index.js; a file that keeps nothing '
        + `and sets nothing up it may name in its manifest's shares:\n${strays.join('\n')}`);
});

test('a file a module shares is there, and imports nothing of the module that is not shared too', async () => {
    for (const { folder, manifest } of await modulesOnTheList()) {
        const all = sourcesUnder(folder);
        for (const shared of manifest.shares ?? []) {
            const file = folder + shared;
            assert.ok(all.includes(file), `${manifest.name} shares ${shared}, which is not in ${folder}`);
            // Importing a shared file must not pull the module in: its own imports stay among the shared ones.
            const own = localImportsOf(file).filter(target => target.startsWith(folder)).map(target => target.slice(folder.length));
            const unshared = own.filter(inside => !manifest.shares.includes(inside) && !SETTINGS_READERS.includes(folder + inside));
            assert.deepEqual(unshared, [], `${file} imports ${unshared.join(', ')}, which ${manifest.name} does not share`);
        }
    }
});
// A shared file may read the module's own reading of the settings, which keeps nothing either.
const SETTINGS_READERS = ['src/agent/fairplay/policy.js'];

test('what a module shares is checked when it is defined', () => {
    assert.throws(() => defineModule({ name: 'x', setup() {}, shares: 'kinds.js' }), /module "x": shares is a list of files/);
    assert.throws(() => defineModule({ name: 'x', setup() {}, shares: ['../agent.js'] }), /shares is a list of files in the module's folder/);
    assert.throws(() => defineModule({ name: 'x', setup() {}, shares: ['kinds'] }), /shares is a list of files/);
    const manifest = defineModule({ name: 'x', setup() {}, shares: ['kinds.js', 'tables/blocks.js'] });
    assert.ok(Object.isFrozen(manifest.shares));
});
