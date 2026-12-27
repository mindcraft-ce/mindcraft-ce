// Where the browser view's block models and textures come from: prismarine-viewer's own for the versions it has,
// made once from the game's client and kept for the rest.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { needsViewerPackages } from '../helpers/viewer_packages.js';
import { tempDir } from '../helpers/temp_dir.js';

const options = { skip: needsViewerPackages };
const { assetsFor } = needsViewerPackages ? {} : await import('../../src/agent/browser_view/assets.js');
const { makeAssets } = needsViewerPackages ? {} : await import('../../src/agent/browser_view/make_assets.js');
const { smallClientJar } = needsViewerPackages ? {} : await import('../helpers/small_client.js');

/** Mojang, with a small client for 26.1.2. */
function mojang() {
    const jar = smallClientJar();
    const answers = [{ versions: [{ id: '26.1.2', url: 'version' }] }, { downloads: { client: { url: 'jar', sha1: createHash('sha1').update(jar).digest('hex') } } }];
    return () => Promise.resolve({ ok: true, json: () => Promise.resolve(answers.shift()), arrayBuffer: () => Promise.resolve(new Uint8Array(jar).buffer) });
}
const texture = ({ root, name }) => path.join(root, 'textures', `${name}.png`);
const models = ({ root, name }) => path.join(root, 'blocksStates', `${name}.json`);

test('a version prismarine-viewer has assets for is drawn with those', options, async () => {
    const assets = await assetsFor('1.21.4', { folder: tempDir('assets-'), make: () => assert.fail('nothing to make') });
    assert.equal(assets.name, '1.21.4');
    assert.ok(existsSync(texture(assets)) && existsSync(models(assets)));
});

test('another version\'s are made once and kept', options, async () => {
    const folder = tempDir('assets-');
    let made = 0;
    const make = (version, into) => { made++; return makeAssets(version, into, { fetch: mojang() }); };
    const assets = await assetsFor('26.1.2', { folder, make });
    assert.equal(assets.name, '26.1.2');
    assert.equal(assets.problem, undefined);
    assert.ok(JSON.parse(readFileSync(models(assets), 'utf8')).stone);
    assert.equal(readFileSync(texture(assets)).subarray(1, 4).toString(), 'PNG');
    assert.deepEqual(await assetsFor('26.1.2', { folder, make }), assets);
    assert.equal(made, 1);
});

test('two agents that make them at once end with one whole set', options, async () => {
    const folder = tempDir('assets-');
    const make = (version, into) => makeAssets(version, into, { fetch: mojang() });
    const [one, other] = await Promise.all([assetsFor('26.1.2', { folder, make }), assetsFor('26.1.2', { folder, make })]);
    assert.deepEqual(one, other);
    assert.ok(JSON.parse(readFileSync(models(one), 'utf8')).stone);
    assert.deepEqual(readdirSync(path.dirname(one.root)), ['26.1.2'], 'nothing half made is left');
});

test('with no way to make them, the newest prismarine-viewer has are used, and it says why', options, async () => {
    const assets = await assetsFor('26.1.2', { folder: tempDir('assets-'), make: () => Promise.reject(new Error('no network')) });
    assert.equal(assets.name, '1.21.4');
    assert.ok(existsSync(models(assets)));
    assert.match(assets.problem, /26\.1\.2.*no network.*1\.21\.4/);
});

/** A rename that is refused as Windows refuses one while another program has a file of the folder open. */
const refusing = times => { let left = times; return (from, to) => (left-- > 0 ? Promise.reject(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })) : rename(from, to)); };

test('a set that can\'t be put in place for a moment is put there after it', options, async () => {
    const folder = tempDir('assets-');
    const make = (version, into) => makeAssets(version, into, { fetch: mojang(), rename: refusing(2), retryMs: 1 });
    const assets = await assetsFor('26.1.2', { folder, make });
    assert.equal(assets.problem, undefined);
    assert.ok(existsSync(models(assets)));
});

test('a set that can\'t be put in place at all is an error, not a set that is there', options, async () => {
    const folder = tempDir('assets-');
    const make = (version, into) => makeAssets(version, into, { fetch: mojang(), rename: refusing(Infinity), retryMs: 1 });
    const assets = await assetsFor('26.1.2', { folder, make });
    assert.equal(assets.name, '1.21.4');
    assert.match(assets.problem, /EPERM/);
    assert.deepEqual(readdirSync(folder), [], 'nothing half made is left');
});
