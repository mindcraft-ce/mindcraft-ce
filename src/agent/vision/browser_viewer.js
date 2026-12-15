import settings from '../settings.js';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);

// The browser view comes from prismarine-viewer, an optional install (`npm ci --omit=optional` leaves it out),
// loaded only when the view is asked for.
export function addBrowserViewer(bot, count_id) {
    if (!settings.render_bot_view) return;
    let prismarineViewer;
    try {
        prismarineViewer = require('prismarine-viewer');
    } catch (error) {
        console.error(`render_bot_view needs the optional package prismarine-viewer, which is not installed (${error.message.split('\n')[0]}). Install it with npm install, without --omit=optional.`);
        return;
    }
    prismarineViewer.mineflayer(bot, { port: 3000+count_id, firstPerson: true, });
}
