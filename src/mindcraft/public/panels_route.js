// The route the bot has planned, drawn on its map (panels_map.js) and told in words beside the map's title. It comes
// with the bot's state once a second (src/agent/page/route.js), so the many plans a bot makes and drops in between are
// never drawn, and a map is drawn again only when the route is another one.
/* global agentEl, socket, isPanelOpen, drawMap, MAP_LAYERS */

const routes = Object.create(null); // name -> { route, key }: the last route told, and its text to compare by
const routeOf = n => routes[n]?.route ?? null;

/** Whether a route goes all the way. The pathfinder's others hold the first part, found so far or before its time ran out. */
function isWhole(route) { return route.status === 'success'; }

/** Where a spot is shown on a canvas `side` pixels wide: where it is, or at the edge on the straight line there from `from`. */
function ontoMap(from, to, side) {
    let part = 1;
    for (const i of [0, 1]) {
        const way = to[i] - from[i];
        if (to[i] < 0) part = Math.min(part, -from[i] / way);
        if (to[i] > side) part = Math.min(part, (side - from[i]) / way);
    }
    return { spot: [0, 1].map(i => from[i] + part * (to[i] - from[i])), inside: part === 1 };
}

/** The mark where a route ends: a ring with a dot in it, or a half-hidden ring at the edge for a place off the map. */
function goalMark(pen, [x, y], inside, dpr) {
    for (const [style, wide] of [['#141517', 4], ['#5fd0ff', 2]]) {
        pen.beginPath(); pen.arc(x, y, 6 * dpr, 0, 2 * Math.PI);
        pen.strokeStyle = style; pen.lineWidth = wide * dpr; pen.stroke();
    }
    if (!inside) return;
    pen.beginPath(); pen.arc(x, y, 2 * dpr, 0, 2 * Math.PI);
    pen.fillStyle = '#5fd0ff'; pen.fill();
}

/** A layer of the map (MAP_LAYERS): the line still to walk, dashed when it is only the first part of the way. */
function drawRoute(pen, { n, picture, at, dpr }) {
    const route = routeOf(n);
    if (!route) return;
    const middle = (x, z) => at(x + 0.5, z + 0.5);
    pen.lineJoin = pen.lineCap = 'round';
    pen.setLineDash(isWhole(route) ? [] : [6 * dpr, 5 * dpr]);
    for (const [style, wide] of [['rgba(0,0,0,0.6)', 5], ['#5fd0ff', 2.5]]) {
        pen.strokeStyle = style; pen.lineWidth = wide * dpr;
        pen.beginPath();
        route.points.forEach(([x, , z], i) => pen[i ? 'lineTo' : 'moveTo'](...middle(x, z)));
        pen.stroke();
    }
    pen.setLineDash([]);
    if (!route.goal) return;
    const [x, , z] = route.points[0], side = at(picture.x + picture.size, picture.z)[0];
    const { spot, inside } = ontoMap(middle(x, z), middle(route.goal.x, route.goal.z), side);
    goalMark(pen, spot, inside, dpr);
}

/** A route in a few words. */
function routeWords(route) {
    if (!route) return 'not walking';
    const { steps, digs, places, goal } = route;
    const partly = !isWhole(route);
    const where = goal ? ` ${partly ? 'toward' : 'to'} ${[goal.x, goal.y, goal.z].filter(part => part !== null).join(', ')}` : '';
    return [`${steps} step${steps === 1 ? '' : 's'}${partly ? ' so far' : ''}${where}`, digs ? `digs ${digs}` : '', places ? `places ${places}` : ''].filter(Boolean).join(' · ');
}

function onRoutes(states) {
    for (const [n, state] of Object.entries(states || {})) {
        const route = state?.answers?.planned_route;
        if (route === undefined) continue; // its state could not be had, or it tells of no route
        const beside = agentEl(n, 'mapMeta');
        if (beside) beside.textContent = beside.title = routeWords(route);
        const key = JSON.stringify(route);
        if (key === (routes[n]?.key ?? 'null')) continue;
        routes[n] = { route, key };
        if (isPanelOpen(n, 'map')) drawMap(n);
    }
}

/** A bot that is out of the game tells of no more states, and walks nowhere. */
function onRouteAgents(agents) {
    const gone = agents.filter(({ in_game }) => !in_game);
    if (gone.length) onRoutes(Object.fromEntries(gone.map(({ name }) => [name, { answers: { planned_route: null } }])));
}

/** Called by startPanels. */
function startRoutes() {
    MAP_LAYERS.push(drawRoute);
    socket.on('state-update', onRoutes);
    socket.on('agents-status', onRouteAgents);
}
