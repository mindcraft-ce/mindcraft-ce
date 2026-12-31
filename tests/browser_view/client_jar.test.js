// Fetching a game version's client from Mojang, whose block models and textures the browser view draws with.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fetchClientJar } from '../../src/agent/browser_view/client_jar.js';

const JAR = Buffer.from('the client');
const sha1 = createHash('sha1').update(JAR).digest('hex');

/** Mojang's three answers: the list of versions, one version's downloads, and the jar. */
function mojang({ jar = JAR, status = 200, downloads = { client: { sha1, url: 'https://mojang.test/client.jar' } } } = {}) {
    const asked = [];
    const answers = {
        'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json': { versions: [{ id: '26.2', url: 'https://mojang.test/26.2.json' }, { id: '26.1.2', url: 'https://mojang.test/26.1.2.json' }] },
        'https://mojang.test/26.1.2.json': { downloads },
        'https://mojang.test/client.jar': jar,
    };
    const fetch = url => {
        asked.push(url);
        const body = answers[url];
        return Promise.resolve({ ok: status === 200, status, json: () => Promise.resolve(body), arrayBuffer: () => Promise.resolve(new Uint8Array(body).buffer) });
    };
    return { fetch, asked };
}

test('the client of the version asked for is fetched and checked', async () => {
    const { fetch, asked } = mojang();
    assert.deepEqual(await fetchClientJar('26.1.2', { fetch }), JAR);
    assert.deepEqual(asked.slice(1), ['https://mojang.test/26.1.2.json', 'https://mojang.test/client.jar']);
});

test('a version Mojang does not list is an error that names it', async () => {
    await assert.rejects(fetchClientJar('9.9', { fetch: mojang().fetch }), /no Minecraft version 9\.9/);
});

test('a download that is not what Mojang says it is is refused', async () => {
    await assert.rejects(fetchClientJar('26.1.2', { fetch: mojang({ jar: Buffer.from('something else') }).fetch }), /checksum/);
});

test('an answer that is no answer says which address gave it', async () => {
    await assert.rejects(fetchClientJar('26.1.2', { fetch: mojang({ status: 503 }).fetch }), /version_manifest_v2\.json answered 503/);
});
