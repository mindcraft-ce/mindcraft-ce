// What a person can do to a bot from the MindServer page that no other module has a part in (docs/mindserver-page.md):
// look at each tool call before it is carried out (pause.js), see its usage limits (limits.js), and see the route it has
// planned (route.js).
//
// It is always set up, and changes nothing until something is switched on, on the page or by its setting.
import { defineModule } from '../framework/index.js';
import { showLimits } from './limits.js';
import { pauseBeforeTools } from './pause.js';
import { showPlannedRoute } from './route.js';

export default defineModule({
    name: 'page_controls',
    about: 'What a person can do to the bot from the MindServer page',
    setup(ctx) {
        showLimits(ctx);
        showPlannedRoute(ctx);
        return { pause: pauseBeforeTools(ctx) };
    },
});
