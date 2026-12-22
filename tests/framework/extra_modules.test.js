// The extra_modules setting: names looked up in one folder, never paths.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadExtraModules, EXTRA_MODULES_DIR } from '../../src/agent/framework/index.js';

const made = [];
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });

/** A folder of extra modules: `files` maps a path under it to the file's text. */
function folderWith(files) {
    const dir = mkdtempSync(path.join(tmpdir(), 'extra-modules-'));
    made.push(dir);
    for (const [name, text] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        writeFileSync(path.join(dir, name), text);
    }
    return dir;
}
const moduleText = name => `export default { name: '${name}', setup() { return '${name} is up'; } };\n`;

test('the folder is extra_modules at the root of the repository', () => {
    assert.equal(path.resolve(EXTRA_MODULES_DIR), path.resolve('extra_modules'));
});

test('names are loaded in the order given, from a folder of their own or a single file', async () => {
    const dir = folderWith({ 'greeter/index.js': moduleText('greeter'), 'log-book.js': moduleText('log_book') });
    const manifests = await loadExtraModules(['log-book', 'greeter'], { dir });
    assert.deepEqual(manifests.map(manifest => manifest.name), ['log_book', 'greeter']);
    assert.equal(manifests[1].setup(), 'greeter is up');
    assert.deepEqual(await loadExtraModules([], { dir }), []);
    assert.deepEqual(await loadExtraModules(undefined, { dir }), []);
});

test('a path is refused, whatever it points at', async () => {
    const dir = folderWith({ 'inner/index.js': moduleText('inner') });
    const outside = folderWith({ 'index.js': moduleText('outside') });
    for (const name of ['../inner', './inner', 'inner/index.js', 'inner/../inner', outside, `${path.relative(dir, outside)}`, 'inner\\index', '.hidden', '', 'a b', 5, null])
        await assert.rejects(loadExtraModules([name], { dir }), /is not a module's name/, `name: ${JSON.stringify(name)}`);
});

test('a name with no file, or a file with no module in it, is an error that says which', async () => {
    const dir = folderWith({ 'empty.js': 'export const nothing = 1;\n', 'wrong.js': 'export default { name: "wrong" };\n' });
    await assert.rejects(loadExtraModules(['missing'], { dir }), /no "missing" in .*looked for missing\/index\.js and missing\.js/);
    await assert.rejects(loadExtraModules(['empty'], { dir }), /"empty" does not export a module as its default: a module is an object/);
    await assert.rejects(loadExtraModules(['wrong'], { dir }), /"wrong" does not export a module as its default: module "wrong" needs a setup/);
    await assert.rejects(loadExtraModules('greeter', { dir }), /a list of names/);
});
