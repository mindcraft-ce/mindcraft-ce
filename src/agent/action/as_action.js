// A module's command that is one of the bot's actions.

/**
 * Makes a command's `perform` run as one of the bot's actions, the way the built-in action commands do: it takes
 * over from whatever the bot was doing, can be interrupted, and gives a result the model can read.
 * @param {string} label - the action's name, as the runner and the logs show it (`action:<label>`)
 * @param {(agent: object, ...args: any[]) => any} fn - the command's work
 * @param {{ timeout?: number }} [options] - how many minutes it may take; no limit when left out
 * @returns {Function} the command's `perform(agent, ...args)`, answering the result's words, or nothing when
 *   the action was cut short; with a `.structured` that answers the whole result, for native tool calls
 */
export function asAction(label, fn, { timeout = -1 } = {}) {
    const run = async (agent, args, structured) => {
        const result = await agent.actions.runAction(`action:${label}`, () => fn(agent, ...args), { timeout });
        if (structured) return result;
        if (result.interrupted && !result.timedout) return;
        return result.message;
    };
    const perform = (agent, ...args) => run(agent, args, false);
    perform.structured = (agent, ...args) => run(agent, args, true);
    return perform;
}
