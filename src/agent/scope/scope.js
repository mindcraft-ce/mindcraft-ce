// Which world, and which dimension of it, the bot is in. World memory is kept one per scope.
import settings from '../settings.js';

/**
 * The scope: which world, and which dimension of it, the bot is in. Memory is kept one per scope.
 *
 * A world is named by the `world_id` setting, or else by its seed as the server shares it (hashed). Not by
 * the server's address: a world opened to LAN gets a new port every session, and memory keyed by the address
 * would start empty each time. Only when there is no seed to go by (some servers hide it by sending zero) is
 * the address used, as the one thing that tells worlds apart.
 */
export function scopeOf(bot, config = settings) {
    const dimension = bot.game?.dimension || 'unknown';
    const seed = bot.worldIdentity && !/^[0,]+$/.test(String(bot.worldIdentity)) ? String(bot.worldIdentity) : null;
    const world = config.world_id || seed;
    return world ? `world:${world}/${dimension}` : `${config.host}:${config.port}/unknown/${dimension}`;
}

