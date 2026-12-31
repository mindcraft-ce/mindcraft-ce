// Serves the page that shows what the bot sees, and tells each page that is open how the world round the bot is and
// what changes in it.
//
// prismarine-viewer's WorldView keeps track of which chunks and mobs a page has. It is handed the world as drawn
// blocks (drawn_world.js), and nothing comes back: a page can look, and do nothing to the bot. It asks nobody who they
// are, so it listens where the MindServer does: on this computer alone, unless MINDCRAFT_BIND_HOST says otherwise. As
// there, a page of another website is not answered.
import { EventEmitter, once } from 'node:events';
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';
import express from 'express';
import { Server } from 'socket.io';
import { WorldView } from 'prismarine-viewer/viewer/lib/worldView.js';
import { isAllowedRequest, isLoopbackBindHost, resolveMindServerBindHost } from '../../mindcraft/security.js';
import { LIBRARY_FILES } from './assets.js';
import { drawnWorldOf } from './drawn_world.js';
import { mobModelOf } from './mob_models.js';

const PAGE = fileURLToPath(new URL('./page/index.html', import.meta.url));
const VIEW_DISTANCE = 6; // chunks, each way

/**
 * @param {object} bot - in the world already
 * @param {object} options
 * @param {number} options.port - 0 for any that is free
 * @param {{page: string, worker: string}} options.code - from buildPageCode
 * @param {{root: string, name: string}} options.assets - from assetsFor
 * @returns {Promise<EventEmitter & {port: number, close: () => Promise<void>}>} once it listens. It tells 'left' when
 *   a page has gone
 */
export async function startViewServer(bot, { port, code, assets }) {
    const app = express();
    app.get('/', (_request, response) => response.sendFile(PAGE));
    for (const name of ['page', 'worker']) app.get(`/${name}.js`, (_request, response) => response.type('js').send(code[name]));
    const models = `blocksStates/${assets.name}.json`;
    app.get(`/${models}`, (_request, response) => {
        // Packed, it is a fortieth of its size, which a page opened from another computer waits for.
        response.type('json').set('Content-Encoding', 'gzip');
        pipeline(createReadStream(path.join(assets.root, models)), createGzip(), response, () => {}); // a page may leave half way
    });
    app.use(express.static(assets.root, { index: false }));
    app.use(express.static(LIBRARY_FILES, { index: false }));

    const http = createServer(app);
    const host = resolveMindServerBindHost();
    http.listen(port, host);
    await once(http, 'listening'); // throws when the port is taken
    const loopbackOnly = isLoopbackBindHost(host);
    const pages = new Server(http, { allowRequest: (request, answer) => answer(null, isAllowedRequest(request.headers, { loopbackOnly })) });
    const drawn = forgiving(drawnWorldOf(bot));
    const view = Object.assign(new EventEmitter(), {
        port: http.address().port,
        close: () => new Promise(resolve => pages.close(() => resolve())), // closes the http server too
    });
    pages.on('connection', page => {
        page.emit('view', { assets: assets.name });
        const stop = showTo(page, bot, drawn);
        page.on('disconnect', () => { stop(); view.emit('left'); });
    });
    return view;
}

/** The world with a column that can't be read left out: WorldView waits for none of its reads, so an error has no taker. */
function forgiving(drawn) {
    let told = false;
    return {
        ...drawn,
        getColumnAt: pos => drawn.getColumnAt(pos).catch(error => {
            if (!told) console.warn(`The browser view leaves out land it can't read: ${error.message}`);
            told = true;
            return null;
        }),
    };
}

/** Keeps one page up to date with the bot, until the function it returns is called. */
function showTo(page, bot, drawn) {
    // What the library tells of the bot's world, in the page's terms.
    const inPageTerms = {
        blockUpdate: change => ({ ...change, stateId: drawn.blockOf(change.stateId) }), // the block it is now
        entity: mob => ({ ...mob, name: mobModelOf(mob.name) }),
    };
    const teller = {
        emit: (name, data) => page.emit(name, inPageTerms[name]?.(data) ?? data),
        on() {}, // the library would take clicks on the page from here
    };
    const world = new WorldView(drawn, VIEW_DISTANCE, bot.entity.position, teller);
    const look = () => {
        const { position, yaw, pitch } = bot.entity;
        page.emit('position', { pos: position, yaw, pitch });
        world.updatePosition(position);
    };
    const unload = pos => world.unloadChunk(pos);
    look();
    world.init(bot.entity.position);
    world.listenToBot(bot);
    bot.on('move', look);
    bot.on('chunkColumnUnload', unload);
    return () => {
        world.removeListenersFromBot(bot);
        bot.off('move', look);
        bot.off('chunkColumnUnload', unload);
    };
}
