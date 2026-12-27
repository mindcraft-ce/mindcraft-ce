// The browser view as a module (`render_bot_view`): a page that shows a person what the bot sees, on a port of the
// agent's own, which the MindServer's page has in a frame. It draws any version of the game (assets.js). It is for the person at the page alone: nothing of it reaches the model.
import { defineModule } from '../framework/index.js';
import { serverProxy } from '../mindserver_proxy.js';
import { missingViewerPackage, viewerLoadError } from '../vision/viewer_packages.js';

// The first agent's port. The MindServer counts on from it the same way (src/mindcraft/mindcraft.js).
const FIRST_PORT = 3000;

export const browserView = defineModule({
    name: 'render_bot_view',
    about: 'A page that shows a person what the bot sees',
    enabled: config => Boolean(config.render_bot_view),
    settings: ['render_bot_view'],
    onlyWatches: true,
    setup,
});

function setup(ctx) {
    const { open = openView, report = status => serverProxy.reportViewerStatus(status) } = ctx.options;
    ctx.at('firstSpawn', async life => {
        let gone = false;
        life.own(() => { gone = true; });
        report({ available: false, error: 'The view is getting ready.' });
        // The bot may have spawned under water, and getting out comes before anything that takes a while.
        if (ctx.agent.spawnSettled) await ctx.agent.spawnSettled;
        try {
            const view = await open(ctx.bot, {
                port: FIRST_PORT + (ctx.agent.count_id ?? 0),
                version: ctx.bot.version,
            });
            if (gone) return view.close();
            life.own(() => view.close());
            report({ available: true, error: null });
        } catch (error) {
            const { message } = missingViewerPackage(error) ? viewerLoadError(error, 'render_bot_view') : error;
            console.error(`The browser view could not start: ${message}`);
            report({ available: false, error: message });
        }
    });
}

/**
 * Opens the view on a bot that is in the world. What it draws with is loaded here, since the packages are an optional
 * install.
 * @param {object} bot
 * @param {object} options
 * @param {number} options.port
 * @param {string} options.version - the game version whose block models to draw with
 */
export async function openView(bot, { port, version }) {
    const [{ assetsFor }, { buildPageCode }, { startViewServer }] = await Promise.all([
        import('./assets.js'), import('./page_code.js'), import('./view_server.js'),
    ]);
    const [assets, code] = await Promise.all([assetsFor(version), buildPageCode()]);
    if (assets.problem) console.warn(assets.problem);
    const view = await startViewServer(bot, { port, code, assets });
    console.log(`The bot's view is at http://localhost:${view.port}`);
    return view;
}

export default browserView;
