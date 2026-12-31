// The route the pathfinder is walking, for whoever needs to know of it.

/**
 * Follows the pathfinder's plans for as long as the module's `ctx` lasts.
 * @param {object} ctx - the module's context
 * @returns {{readonly path: object[]|null, readonly status: string|null}} `path` is the list the pathfinder itself walks, which
 *   it drops each step from as it is passed, so it is to be read and never changed; null with no route. `status` is what the
 *   search that found it said (`success`, `partial`, ...)
 */
export function followPlannedRoute(ctx) {
    let plan = null;
    // a stand-in for a bot, in a test of something else, may tell of nothing
    if (typeof ctx.bot?.on === 'function') {
        ctx.listen(ctx.bot, 'path_update', result => { plan = Array.isArray(result?.path) ? result : null; });
        for (const event of ['path_reset', 'path_stop', 'goal_reached']) ctx.listen(ctx.bot, event, () => { plan = null; });
    }
    return { get path() { return plan?.path ?? null; }, get status() { return plan?.status ?? null; } };
}
