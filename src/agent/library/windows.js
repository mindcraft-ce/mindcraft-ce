// Opening windows: chests, furnaces, crafting tables, villagers' trades.

// How long after a failed open a window that turns up is still taken to be that open's.
const LATE_WINDOW_MS = 3000;

// For each bot, the call that stands down the late closer its last failed open left waiting.
const lateClosers = new WeakMap();

/**
 * Runs `open`, a mineflayer call that opens a window, and gives back what it gives. The wait for the window is
 * called off the moment the action is interrupted: a server that will not open a window says nothing, so the
 * wait is all there is, and an uninterruptible one keeps the agent from stopping.
 *
 * When the open fails before any window arrived (the wait timed out or was called off), the server may still
 * open that window a moment later, and nothing would close it. A window that turns up within a few seconds is
 * closed again, unless another open has started since: mineflayer hands a window to whichever open is waiting
 * for one, so from then on a window that turns up belongs to that open. A failure after the window arrived
 * (a craft click refused, say) leaves nothing to close later: the window came, and the open that failed closes
 * it itself.
 */
export async function opening(bot, open) {
    lateClosers.get(bot)?.();
    const watch = setInterval(() => { if (bot.interrupt_code) bot.cancelWindowOpen?.(); }, 100);
    let windowCame = false;
    const sawWindow = () => { windowCame = true; };
    bot.on?.('windowOpen', sawWindow);
    try {
        return await open();
    } catch (err) {
        if (!windowCame) closeLateWindow(bot);
        throw err;
    } finally {
        clearInterval(watch);
        bot.removeListener?.('windowOpen', sawWindow);
    }
}

function closeLateWindow(bot) {
    if (typeof bot.on !== 'function') return;
    const late = (window) => {
        standDown();
        try { bot.closeWindow(window); } catch (err) { /* gone already */ }
    };
    const timer = setTimeout(() => standDown(), LATE_WINDOW_MS);
    timer.unref?.();
    const standDown = () => {
        clearTimeout(timer);
        bot.removeListener?.('windowOpen', late);
        if (lateClosers.get(bot) === standDown) lateClosers.delete(bot);
    };
    bot.on('windowOpen', late);
    lateClosers.set(bot, standDown);
}
