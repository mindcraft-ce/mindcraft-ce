// How things stand, told with each request of a model that decides or acts (lines.js). It reads only what the bot
// knows of itself: its bag, the time, and a place it saved as its home. So there is nothing here for fair play to limit.
import { defineModule, runAlone } from '../framework/index.js';
import { SITUATION } from '../../models/points.js';
import { foodCarried } from '../library/had.js';
import { timeOfDay } from '../library/night.js';
import { isWorn, usesLeft } from '../library/tool_wear.js';
import { situationLines } from './lines.js';

// Whoever decides or acts. The RP role only puts a message that is already written in the bot's voice.
const ROLES = new Set(['brain', 'task', 'conversation', 'coding']);
// The names people give the place they live at, in the order they are looked for.
const HOMES = ['home', 'base'];

/** How things stand, as a module of the agent (docs/framework.md). */
export const situation = defineModule({
    name: 'situation',
    about: 'Tells the models what is worth acting on: a full bag, little food, nightfall, worn tools, the way home',
    enabled: config => config.situation === true,
    settings: ['situation'],
    setup,
});

/**
 * Sets it up on an agent by hand: a test, a live scene.
 * @param {object} agent
 * @param {object} [options] - `foods(bot)`, a food table in the game data's place, and `config`, the settings to go by
 */
export const installSituation = (agent, options) => runAlone(situation, agent, options);

function setup(ctx) {
    ctx.intercept(SITUATION, 'facts', (next, role) => {
        const lines = next(role);
        // A bot between two worlds has no bag or no place for a moment, and a request can go out just then.
        if (!ROLES.has(role) || !ctx.bot.inventory?.items || !ctx.bot.entity?.position) return lines;
        return [...lines, ...situationLines(lookAt(ctx, ctx.options.foods?.(ctx.bot)))];
    });
}

function lookAt({ agent, bot }, foods) {
    const items = bot.inventory.items();
    const dimension = String(bot.game?.dimension ?? '').replace('minecraft:', '');
    // In creative mode a player takes what they like, never goes hungry and wears nothing out.
    const creative = bot.game?.gameMode === 'creative';
    return {
        freeSlots: creative ? null : bot.inventory.emptySlotCount?.() ?? null,
        food: creative ? null : foodCarried(bot, foods),
        timeOfDay: timeOfDay(bot),
        timeStandsStill: bot.time?.doDaylightCycle === false,
        dimension,
        worn: creative ? [] : items.filter(isWorn).map(item => ({ name: item.name, left: usesLeft(item) })),
        here: bot.entity.position,
        // A saved place doesn't say which dimension it is in. A home is nearly always in the Overworld, so it is told of
        // only there: a direction taken from the Nether would point nowhere.
        home: dimension === 'overworld' ? homeOf(agent) : null,
    };
}

// A place is saved as the model or a player wrote it, often with a capital. It is told of in that spelling, which is the
// one the bot can be sent to.
function homeOf(agent) {
    const places = Object.entries(agent.memory_bank?.getJson() ?? {});
    for (const home of HOMES) {
        const found = places.find(([name]) => name.toLowerCase() === home);
        if (found) { const [name, [x, y, z]] = found; return { name, x, y, z }; }
    }
    return null;
}
