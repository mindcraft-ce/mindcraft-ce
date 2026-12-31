// A Minecraft version's client, from Mojang's own servers, as its launcher fetches it: the block models and textures
// the browser view draws with are in it. They are Mojang's, so they are fetched to the computer that draws with
// them, and never come with this repository.
import { createHash } from 'node:crypto';

const VERSIONS_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';

/**
 * The client's jar, checked against the checksum Mojang gives for it.
 * @param {string} version - a game version, such as '26.1.2'
 * @param {object} [options]
 * @param {typeof globalThis.fetch} [options.fetch]
 * @returns {Promise<Buffer>}
 */
export async function fetchClientJar(version, { fetch = globalThis.fetch } = {}) {
    const answerOf = async url => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`${url} answered ${response.status}`);
        return response;
    };
    const { versions } = await (await answerOf(VERSIONS_URL)).json();
    const listed = versions.find(({ id }) => id === version);
    if (!listed) throw new Error(`Mojang lists no Minecraft version ${version}`);
    const { downloads } = await (await answerOf(listed.url)).json();
    const jar = Buffer.from(await (await answerOf(downloads.client.url)).arrayBuffer());
    if (createHash('sha1').update(jar).digest('hex') !== downloads.client.sha1) {
        throw new Error(`the Minecraft ${version} client that was downloaded doesn't match Mojang's checksum`);
    }
    return jar;
}
