// The usage limits in force, for the MindServer page to show beside what was used. The page changes them as it does any
// setting (`usage_budget`), which the bot takes up as it plays (src/agent/live_settings.js).
import { LIMITS } from '../../models/usage.js';
import { PAGE_REQUESTS } from './points.js';

/** @param {object} ctx - the module's context */
export function showLimits(ctx) {
    const inForce = agent => Object.fromEntries(LIMITS.map(key => [key, agent.prompter?.usage?.config?.[key] ?? null]));
    ctx.register(PAGE_REQUESTS, { name: 'usage_limits', state: inForce, answer: inForce });
}
