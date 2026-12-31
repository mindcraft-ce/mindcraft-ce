// A page of the browser view (src/agent/browser_view/) without a browser: the meshing worker as it is served, run in
// a sandbox, and a connection to the bot's side that hands it what comes in, as the page does. So a test can ask which
// block the page has at a spot, and how many faces it draws there.
import vm from 'node:vm';
import { io } from 'socket.io-client';
import { Vec3 } from 'vec3';
import { World } from '../../src/agent/browser_view/page/world.js';

/**
 * The worker, running.
 * @param {string} code - its script
 * @returns {{send: (message: object) => void, mesh: () => object[]}} `mesh` lets its timer tick once and gives what
 *   it answered
 */
export function runWorker(code) {
    const answers = [], ticks = [], self = {};
    const inside = vm.createContext({ self, console, postMessage: message => answers.push(message), setInterval: fn => ticks.push(fn) });
    vm.runInContext(code, inside);
    // A browser makes a message anew inside the worker, so that its lists are lists there.
    const parseInside = vm.runInContext('JSON.parse', inside);
    const madeInside = message => (message.json ? { ...message, json: parseInside(JSON.stringify(message.json)) } : message);
    return { send: message => self.onmessage({ data: madeInside(message) }), mesh: () => { ticks.forEach(tick => tick()); return answers.splice(0); } };
}

/** The low corner of the section a position is in. */
const sectionOf = pos => ({ x: pos.x & ~15, y: pos.y & ~15, z: pos.z & ~15 });

/** A column as a browser is handed it: its cells as an ArrayBuffer of their bytes, where Node's socket gives a Buffer. */
export const asInBrowser = ({ cells, ...chunk }) => ({ ...chunk, cells: new Uint8Array(cells.buffer, cells.byteOffset, cells.byteLength).slice().buffer });

/**
 * Opens the page of a view that is up.
 * @param {number} port
 * @returns {Promise<object>} `blockAt(pos)`, the block the page has there, or null; `facesAt(pos)`, how many faces it
 *   draws in that cell; `at()`, where the bot looks from; `mobs`, by number; `columns()`, how many it has; `close()`
 */
export async function openPage(port) {
    const get = async file => (await fetch(`http://127.0.0.1:${port}/${file}`)).text();
    const worker = runWorker(await get('worker.js'));
    const world = new World();
    const columns = new Set(), mobs = new Map();
    let position = null;

    const socket = io(`http://127.0.0.1:${port}`, { transports: ['websocket'], reconnection: false });
    socket.on('position', now => { position = now; });
    socket.on('entity', mob => (mob.delete ? mobs.delete(mob.id) : mobs.set(mob.id, { ...mobs.get(mob.id), ...mob })));
    socket.on('loadChunk', ({ x, z, chunk: received }) => {
        const chunk = asInBrowser(received);
        world.addColumn(x, z, chunk);
        columns.add(`${x},${z}`);
        worker.send({ type: 'chunk', x, z, chunk });
    });
    socket.on('unloadChunk', ({ x, z }) => { world.removeColumn(x, z); columns.delete(`${x},${z}`); worker.send({ type: 'unloadChunk', x, z }); });
    socket.on('blockUpdate', ({ pos, stateId }) => { world.setBlockStateId(new Vec3(pos.x, pos.y, pos.z), stateId); worker.send({ type: 'blockUpdate', pos, stateId }); });
    await new Promise((resolve, reject) => {
        socket.on('connect_error', reject);
        socket.on('view', ({ assets }) => {
            worker.send({ type: 'version', version: assets });
            get(`blocksStates/${assets}.json`).then(text => { worker.send({ type: 'blockStates', json: JSON.parse(text) }); resolve(); }, reject);
        });
    });

    return {
        mobs,
        at: () => position,
        columns: () => columns.size,
        blockAt: pos => world.getBlock(pos),
        facesAt(pos) {
            worker.send({ type: 'dirty', ...sectionOf(pos), value: true });
            const drawn = worker.mesh().find(({ type }) => type === 'geometry');
            if (!drawn) return 0;
            const { positions, normals, sx, sy, sz } = drawn.geometry;
            const corner = [pos.x, pos.y, pos.z], middle = [sx, sy, sz];
            let faces = 0;
            for (let i = 0; i < positions.length; i += 12) { // four corners of three numbers
                // A face on the border of two cells belongs to the one it faces away from.
                const within = corner.every((low, axis) => {
                    const sum = positions[i + axis] + positions[i + 3 + axis] + positions[i + 6 + axis] + positions[i + 9 + axis];
                    const inward = middle[axis] + sum / 4 - normals[i + axis] * 0.01;
                    return inward >= low && inward <= low + 1;
                });
                if (within) faces++;
            }
            return faces;
        },
        close: () => socket.close(),
    };
}
