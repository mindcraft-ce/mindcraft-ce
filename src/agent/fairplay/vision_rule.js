// Whether Mindcraft's camera may take pictures under fair play: native vision's tools, and the older
// `!lookAtPlayer` and `!lookAtPosition` (`allow_vision`).
//
// Both hand the model a picture from the bot's eye, drawn by prismarine-viewer from the blocks the server sent.
// That renderer reads no light level: every face is lit by one fixed ambient and one fixed directional light, shaded only by the solid blocks beside it, under a sky that is always light blue
// (prismarine-viewer 1.33.0, viewer/lib/viewer.js and viewer/lib/models.js). A cave the bot stands at the mouth
// of, which a player sees as black, and the land at midnight come out in full daylight. Under fair play that
// would show the model what a player couldn't see, so the camera is off while fair play limits sight. With
// fair play off, or with `sight` set to "all", it shows nothing fair play holds back.
import { resolvePolicy } from './policy.js';

/**
 * Whether the camera's pictures are within what fair play lets the bot see.
 * @param {object} [profile] - the bot's profile; its keys win over the settings', as fair play reads them
 * @param {object} [settings]
 * @returns {boolean}
 */
export function cameraIsFair(profile = {}, settings = {}) {
    try {
        const policy = resolvePolicy({ ...settings, ...(profile ?? {}) });
        return policy.mode === 'off' || policy.sight === 'all';
    } catch {
        return false; // a fair-play setting that doesn't make sense: fair play will refuse to start, and shows nothing
    }
}
