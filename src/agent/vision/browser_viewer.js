import settings from '../settings.js';
import { createRequire } from 'module';
import { viewerLoadError } from './viewer_packages.js';

const require = createRequire(import.meta.url);

// The browser view comes from prismarine-viewer, an optional install (`npm ci --omit=optional` leaves it out),
// loaded only when the view is asked for.
export function addBrowserViewer(bot, count_id) {
    if (!settings.render_bot_view) return;
    let prismarineViewer;
    try {
        prismarineViewer = require('prismarine-viewer');
    } catch (error) {
        console.error(viewerLoadError(error, 'render_bot_view').message);
        return;
    }
    prismarineViewer.mineflayer(bot, { port: 3000+count_id, firstPerson: true, });
}
