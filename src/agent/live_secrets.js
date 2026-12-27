// Takes an agent's keys, and the logins in addresses, out of text a module shows. The keys that a change of its settings
// brings while it plays are among them.
import { knownSecrets, scrubber, withoutSecretFields } from '../utils/secrets.js';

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
    return text => withoutSecretFields(scrub(text));
}
