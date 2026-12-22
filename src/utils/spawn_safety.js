import { withoutAction } from '../agent/action_context.js';

const WATER_BLOCK_NAMES = new Set(['water', 'bubble_column']);

function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Returns true when the bot's head is submerged. If the head block is not
 * loaded yet, fall back to Mineflayer's water state.
 */
export function isUnderwaterSpawn(bot) {
    const position = bot?.entity?.position;
    if (!position) return false;

    let headBlock = null;
    if (typeof bot.blockAt === 'function') {
        const headPosition = typeof position.offset === 'function'
            ? position.offset(0, 1, 0)
            : { x: position.x, y: position.y + 1, z: position.z };
        try {
            headBlock = bot.blockAt(headPosition);
        } catch {
            headBlock = null;
        }
    }

    // Water plants and waterlogged blocks may occupy the head cell while Mineflayer
    // still correctly reports that the entity is in water. Treat either signal as
    // submerged, but a clear air head means the bot is not actually submerged even
    // if isInWater is momentarily true (e.g. shallow water, or a not-yet-loaded cell).
    if (WATER_BLOCK_NAMES.has(headBlock?.name)) return true;
    if (headBlock && /^(air|cave_air|void_air)$/.test(headBlock.name)) return false;
    return bot.entity.isInWater === true;
}

/**
 * Cancel any active route and swim vertically until the bot's head is clear.
 * Jump is always released, including after timeout or disconnect.
 */
export async function escapeSpawnWater(bot, {
    timeoutMs = 8000,
    pollIntervalMs = 100
} = {}) {
    if (!bot || typeof bot.setControlState !== 'function') {
        throw new TypeError('A Mineflayer bot with setControlState() is required.');
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0
        || !Number.isFinite(pollIntervalMs) || pollIntervalMs <= 0) {
        throw new RangeError('Spawn recovery timeout and poll interval must be positive numbers.');
    }
    if (!isUnderwaterSpawn(bot)) return { recovered: false, elapsedMs: 0 };

    const startedAt = Date.now();
    try {
        // Spawn recovery must be able to take control even if a previous action
        // was cancelled as the bot died or disconnected.
        withoutAction(() => {
            bot.pathfinder?.setGoal?.(null);
            bot.clearControlStates?.();
            bot.setControlState('jump', true);
        });
        while (Date.now() - startedAt < timeoutMs) {
            if (bot.interrupt_code) return { recovered: false, interrupted: true, elapsedMs: Date.now() - startedAt };
            await wait(pollIntervalMs);
            if (bot.interrupt_code) return { recovered: false, interrupted: true, elapsedMs: Date.now() - startedAt };
            if (!isUnderwaterSpawn(bot)) {
                return { recovered: true, elapsedMs: Date.now() - startedAt };
            }
        }
        throw new Error(`Bot remained underwater after ${timeoutMs}ms of upward swimming.`);
    } finally {
        try {
            withoutAction(() => bot.setControlState('jump', false));
        } catch {
            // A disconnect may close the connection during cleanup; preserve the original result.
        }
    }
}
