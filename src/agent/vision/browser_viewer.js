import settings from '../settings.js';
import { createRequire } from 'module';
import { viewerLoadError } from './viewer_packages.js';
import { serverProxy } from '../mindserver_proxy.js';

const require = createRequire(import.meta.url);

// The browser view comes from prismarine-viewer, an optional install (`npm ci --omit=optional` leaves it out),
// loaded only when the view is asked for. The agent process reports success/failure to the MindServer so the
// page can show an error instead of loading a dead localhost iframe.
export function addBrowserViewer(bot, count_id, { loadViewer = (name) => require(name), report = (status) => serverProxy.reportViewerStatus(status) } = {}) {
    if (!settings.render_bot_view) return { available: false, skipped: true };
    try {
        const prismarineViewer = loadViewer('prismarine-viewer');
        prismarineViewer.mineflayer(bot, { port: 3000+count_id, firstPerson: true, });
        report({ available: true, error: null });
        return { available: true };
    } catch (error) {
        const failure = error?.code ? viewerLoadError(error, 'render_bot_view') : error ?? new Error('Viewer failed to start');
        console.error(failure.message || String(failure));
        report({ available: false, error: failure.message || String(failure) });
        return { available: false, error: failure };
    }
}
