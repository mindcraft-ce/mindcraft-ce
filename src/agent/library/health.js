/**
 * Health in whole points, for a model or a person to read. It is rounded up, as the game draws its hearts, so a bot with
 * less than a point left still has 1, and only a dead one has 0.
 * @param {number} health - out of 20, as the bot has it
 */
export const shownHealth = health => Math.ceil(health);
