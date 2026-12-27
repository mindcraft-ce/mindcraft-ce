// When a change of an agent's settings is taken up, for the MindServer: by the bot as it plays, or by its next start.
//
// Each setting says so itself, in `applies` in settings_spec.json, which the page reads too:
// - `live`: a running bot takes it up at once (src/agent/live_settings.js).
// - `restart`: it is part of how the bot connects or is put together, so it waits for a restart.
// - `start`: it is only read as a bot starts, so there is nothing for a running one to take up.
// - `app`: it is read as Mindcraft itself starts, and an agent's own copy of it does nothing.
import { isDeepStrictEqual } from 'node:util';

export const APPLIES = Object.freeze(['live', 'restart', 'start', 'app']);

/** When a change of this setting is taken up. One the spec says nothing of waits for a restart, which always works. */
export const appliesWhen = (spec, key) => spec[key]?.applies ?? 'restart';

// What a profile holds besides the settings it overrides is its models, prompts and examples, which a running bot
// takes up. Its skin is put on at login.
const profileAppliesWhen = (spec, key) => (key === 'skin' ? 'start' : Object.hasOwn(spec, key) ? appliesWhen(spec, key) : 'live');

// A setting that was never given stands for its default.
const valueOf = (spec, settings, key) => settings?.[key] ?? spec[key]?.default ?? null;

const keysOf = (...objects) => [...new Set(objects.flatMap(object => Object.keys(object ?? {})))];

/**
 * The names of what differs between two versions of an agent's settings, its profile's included, by when each is
 * taken up.
 * @param {object} spec - settings_spec.json
 * @returns {{live: string[], restart: string[], start: string[], app: string[]}}
 */
export function changedSettings(spec, before, after) {
    const changed = Object.fromEntries(APPLIES.map(when => [when, []]));
    const note = (when, key) => { if (!changed[when].includes(key)) changed[when].push(key); };
    for (const key of keysOf(before, after)) {
        if (key === 'profile' || isDeepStrictEqual(valueOf(spec, before, key), valueOf(spec, after, key))) continue;
        note(appliesWhen(spec, key), key);
    }
    const inProfile = (settings, key) => settings?.profile?.[key] ?? null;
    for (const key of keysOf(before?.profile, after?.profile)) {
        if (!isDeepStrictEqual(inProfile(before, key), inProfile(after, key))) note(profileAppliesWhen(spec, key), key);
    }
    return changed;
}

/**
 * The settings a running bot is to have now: the new ones, with each that waits for a restart as the bot runs with it.
 * @param {object} running - the settings its process started with
 */
export function settingsForNow(spec, running, after) {
    const now = { ...after, profile: { ...after.profile } };
    const putBack = (to, from, key) => { if (from?.[key] === undefined) delete to[key]; else to[key] = from[key]; };
    for (const key of changedSettings(spec, running, after).restart) {
        putBack(now, running, key);
        putBack(now.profile, running.profile, key);
    }
    return now;
}

/**
 * Asks something of an agent's process, and waits for as long as it takes to answer.
 * @param {object} socket - the agent's
 * @returns {Promise<any>} its answer, or null when it disconnects first
 */
export function answerOf(socket, event, ...args) {
    return new Promise(resolve => {
        const gone = () => resolve(null);
        socket.once('disconnect', gone);
        socket.emit(event, ...args, answer => { socket.off('disconnect', gone); resolve(answer); });
    });
}
