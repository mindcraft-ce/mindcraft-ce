// Takes an agent's keys out of text a module shows, those included that a change of its settings brings while it plays.
import { knownSecrets, scrubber } from '../utils/secrets.js';

/**
 * @param {object} ctx - the module's context
 * @returns {(text: string) => string} A key that is no longer in use stays hidden too.
 */
export function scrubberFor(ctx) {
    const known = new Set();
    let scrub;
    const learn = () => {
        for (const secret of knownSecrets(ctx.config, ctx.profile)) known.add(secret);
        scrub = scrubber([...known]);
    };
    learn();
    if (ctx.agent.liveSettings) ctx.listen(ctx.agent.liveSettings.events, 'changed', learn);
    return text => scrub(text);
}
