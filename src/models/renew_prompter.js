// Gives a prompter in use the models, prompts and examples of other settings.
//
// A prompter works all of those out as it is made. So one is made for the new settings, which checks them on the way,
// and what it came to is moved into the one in use. That one stays the agent's: whoever holds it (the agent system, a
// module, a request under way) goes on with it, and a request already sent ends on the model it was sent to.
import { Prompter } from './prompter.js';

// What a prompter keeps of its own: whose it is, what it has under way and what was spent.
const KEPT = new Set(['agent', 'profile', 'usage', 'pendingControllers', 'cancelEpoch', 'roleEpochs', 'last_prompt_time',
    'awaiting_coding']);

/**
 * A prompter for the settings in force now, to take over from (`takeOver`). Throws when they are wrong.
 * @param {Prompter} prompter - the one in use, whose meter counts the new models too
 * @param {object} profile - the profile as it was given, without the defaults a prompter fills in
 */
export const prompterFor = (prompter, profile) => new Prompter(prompter.agent, profile, { usage: prompter.usage });

/**
 * Moves what a fresh prompter came to into the one in use, but for its profile.
 * @returns {() => void} puts back what was there
 */
export function takeOver(prompter, fresh) {
    const before = {};
    for (const key of Object.keys(fresh)) if (!KEPT.has(key)) { before[key] = prompter[key]; prompter[key] = fresh[key]; }
    return () => Object.assign(prompter, before);
}
