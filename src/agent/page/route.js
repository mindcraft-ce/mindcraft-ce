// The route the bot has planned, for the MindServer page to draw.
//
// Plans come and go many times a second while the bot looks for a way, and most are never walked. Nothing is done with
// one as it comes: the page is told of the route there is when it asks for the bot's state, once a second and only
// while it is open. What it gets is the plan the bot made, so under fair play it crosses only what the bot knows of.
import { followPlannedRoute } from '../body/planned_route.js';
import { PAGE_REQUESTS } from './points.js';

// The most corners of a route that are sent. A longer one is drawn as far as they go.
const MAX_POINTS = 500;

/** The points of a line of blocks where it turns, with its two ends: enough to draw it. */
export function corners(points) {
    // which way one point is from another, whatever the distance
    const way = ([ax, ay, az], [bx, by, bz]) => { const far = Math.max(Math.abs(bx - ax), Math.abs(by - ay), Math.abs(bz - az)) || 1; return `${(bx - ax) / far},${(by - ay) / far},${(bz - az) / far}`; };
    return points.filter((point, i) => i === 0 || i === points.length - 1 || way(points[i - 1], point) !== way(point, points[i + 1]));
}

/** Where a goal of the pathfinder's is, or null when it has no one place. */
function placeOf(goal) {
    if (!Number.isFinite(goal?.x) || !Number.isFinite(goal?.z)) return null;
    return { x: Math.floor(goal.x), y: Number.isFinite(goal.y) ? Math.floor(goal.y) : null, z: Math.floor(goal.z) };
}

/** @param {object} ctx - the module's context */
export function showPlannedRoute(ctx) {
    const route = followPlannedRoute(ctx);
    const count = (path, key) => path.reduce((sum, step) => sum + (step[key]?.length ?? 0), 0);
    const now = () => {
        const { path, status } = route;
        if (!path?.length) return null;
        return {
            status, steps: path.length, digs: count(path, 'toBreak'), places: count(path, 'toPlace'),
            points: corners(path.map(({ x, y, z }) => [Math.floor(x), Math.floor(y), Math.floor(z)])).slice(0, MAX_POINTS),
            goal: placeOf(ctx.bot.pathfinder?.goal),
        };
    };
    ctx.register(PAGE_REQUESTS, { name: 'planned_route', state: now, answer: now });
}
