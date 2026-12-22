import { actionContext, onActionCleanup } from './action_context.js';

/** Report a skill checkpoint without letting an aborted action refresh the watchdog. */
export function reportSkillProgress(bot, message, owner = actionContext(bot)) {
    if (owner?.signal.aborted) return false;
    bot.emit?.('skill_progress', { message });
    return true;
}

/**
 * Forward real Mineflayer inventory/window changes while bot.craft() is pending.
 * This is deliberately event-driven: a stalled craft that stops producing slot
 * updates must still become unhealthy in the action watchdog.
 */
export async function withCraftProgress(bot, message, operation) {
    const owner = actionContext(bot);
    const observed = new Set();
    let lastUpdate = 0;

    const onSlotUpdate = (slot) => {
        if (owner?.signal.aborted) return;
        const now = Date.now();
        // Crafting can update several slots in a burst. Bound progress messages
        // without masking a genuine pause in the operation.
        if (now - lastUpdate < 500) return;
        lastUpdate = now;
        reportSkillProgress(bot, `${message}: window slot ${slot} updated.`, owner);
    };

    const attachWindow = (window) => {
        if (!window?.on || observed.has(window)) return;
        observed.add(window);
        window.on('updateSlot', onSlotUpdate);
    };

    const onWindowOpen = (window) => {
        attachWindow(window);
        if (!owner?.signal.aborted)
            reportSkillProgress(bot, `${message}: crafting window opened.`, owner);
    };

    const cleanup = () => {
        bot.off?.('windowOpen', onWindowOpen);
        for (const window of observed) window.off?.('updateSlot', onSlotUpdate);
        observed.clear();
    };

    attachWindow(bot.inventory);
    attachWindow(bot.currentWindow);
    bot.on?.('windowOpen', onWindowOpen);
    const removeCleanup = onActionCleanup(bot, cleanup);

    try {
        return await operation();
    } finally {
        cleanup();
        removeCleanup();
    }
}
