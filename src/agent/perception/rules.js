// The rules of sight: what a bot may take as seen and heard.
//
// Perception (perception.js) reads the raw world and hands on only what these rules let through. Whoever
// makes a perception gives it the rules to see under. The values here are the strict ones: what a survival
// player's own eyes and ears give them. A caller that wants more changes a rule by name: `fov_degrees: 360`
// sees all round the bot, and `sight: 'all'` takes every loaded block as seen.

export const SIGHT_RULES = Object.freeze({
    sight: 'rays',                    // which blocks count as seen: 'rays' (a straight line from the eye reaches
                                      // one), 'open_face' (any block in range and on screen that touches a cell sight
                                      // passes through), 'all' (every loaded block)
    players_through_walls: 'nametag', // 'nametag': a standing player's name tag shows through walls when it is on
                                      // screen. Perception applies only this value: under true or false it sees a
                                      // player only as it sees a mob. true (known through walls) is left to the
                                      // caller, as fair play's searches act on it
    fov_degrees: 70,                  // the game's field-of-view number: the screen's height in degrees, 30 to
                                      // 110, or 360 for all around. 70 is Java's default, about 102 across on a
                                      // 16:9 screen
    sight_distance: 'server',         // how far a block is seen: 'server' (whatever is loaded) or a number of blocks
    entity_distance: 64,              // how far a mob or a player is seen, in blocks
    hearing_radius: 16,               // how far a sound is heard, in blocks
});

const CHOICES = {
    sight: ['rays', 'open_face', 'all'],
    players_through_walls: ['nametag', true, false],
};

// The numeric rules, and the numbers each may take.
const RANGES = {
    // The game's own slider runs from 30 to 110. 360 is not a screen: it means the bot sees all around.
    fov_degrees: { min: 30, max: 110, also: [360], text: 'the game\'s field of view, 30 to 110 degrees, or 360 for all around' },
    entity_distance: { min: 0, max: Infinity, text: 'a number of blocks, 0 or more' },
    hearing_radius: { min: 0, max: Infinity, text: 'a number of blocks, 0 or more' },
};

/**
 * What is wrong with a value for a rule of sight, as the end of a sentence ("must be ..."), or null when
 * the value is one the rule can take. A number out of range doesn't fail where it is used: a negative
 * hearing radius hears nothing, and an infinite one hears the whole server. So it is caught here, at startup.
 * @param {string} key - one of SIGHT_RULES's
 * @param {*} value
 * @returns {string|null}
 */
export function sightRuleFault(key, value) {
    if (CHOICES[key]) return CHOICES[key].includes(value) ? null : `must be one of ${CHOICES[key].join(', ')}`;
    if (key === 'sight_distance') {
        return value === 'server' || (Number.isFinite(value) && value > 0) ? null : 'must be "server" or a positive number';
    }
    const { min, max, also = [], text } = RANGES[key];
    const inRange = also.includes(value) || (Number.isFinite(value) && value >= min && value <= max);
    return inRange ? null : `must be ${text}`;
}

/**
 * The strict rules of sight, with some of them changed.
 * @param {object} [custom] - the rules to change, by name
 * @returns {object} frozen rules, for createPerception's `rules`
 */
export function sightRules(custom = {}) {
    for (const [key, value] of Object.entries(custom)) {
        if (!(key in SIGHT_RULES)) throw new Error(`Unknown rule of sight: ${key}`);
        const fault = sightRuleFault(key, value);
        if (fault) throw new Error(`The rule of sight ${key} ${fault}`);
    }
    return Object.freeze({ ...SIGHT_RULES, ...custom });
}
