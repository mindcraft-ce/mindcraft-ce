// The bot's hands on a furnace: opening it, reading its three slots, putting in and taking out, closing
// it. The only file in smelting that touches a window.
//
// A furnace is opened as every window is (library/windows.js): the wait ends when the action is stopped, and a
// window that turns up after the bot stopped waiting is closed again. A put or a take can wait for ever for an
// answer (the furnace just broken, a server that lags or refuses), so each is given a deadline.
//
// Counts are read from the furnace's slots, before and after: what a call says it did isn't taken on
// trust. What goes in is also counted from what left the bot's hands, because fuel put into a furnace with
// something to smelt catches at once: the slot then shows one less than went in. The bot's hands are read
// from the window's own copy of its inventory, not from `bot.inventory`: mineflayer copies that back only when the
// window closes, so until then it shows what the bot had before.
import { withoutAction } from '../action_context.js';
import { opening } from '../library/windows.js';
import { cleanName } from './recipes.js';

const SLOT = Object.freeze({ input: 0, fuel: 1, output: 2 });
const TAKE = Object.freeze({ input: 'takeInput', fuel: 'takeFuel', output: 'takeOutput' });
const PUT = Object.freeze({ input: 'putInput', fuel: 'putFuel' });

/** `promise`, or an error saying `what` when it takes longer than `ms`. */
function within(promise, ms, what) {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(what), { late: true })), ms); });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * How many of an item the bot holds, as the open window shows it: the window's copy of the bot's inventory
 * when it has one, else the bot's inventory. Null when neither can be read.
 */
function carried(bot, window, name) {
    const start = window?.inventoryStart;
    const count = items => items.filter(item => item && cleanName(item.name) === name).reduce((sum, item) => sum + item.count, 0);
    if (Number.isInteger(start) && Array.isArray(window.slots) && window.slots.length > start) return count(window.slots.slice(start));
    const items = bot.inventory?.items?.();
    return Array.isArray(items) ? count(items) : null;
}

/**
 * How many more of an item the bot has room for, as the open window shows its bag: in stacks of it that aren't
 * full, and in empty slots. Infinity when the window doesn't show the bag.
 */
function roomFor(bot, window, name) {
    const start = window?.inventoryStart;
    if (!Number.isInteger(start) || !Array.isArray(window.slots) || window.slots.length <= start) return Infinity;
    const stackSize = bot.registry?.itemsByName?.[name]?.stackSize ?? 64;
    return window.slots.slice(start, window.inventoryEnd ?? undefined)
        .reduce((room, item) => room + (!item ? stackSize : cleanName(item.name) === name ? Math.max(0, stackSize - item.count) : 0), 0);
}

/** A slot's stack as `{name, count}`, or null when it is empty. */
function stackIn(window, which) {
    const item = window?.slots?.[SLOT[which]];
    return item?.name && item.count > 0 ? { name: cleanName(item.name), count: item.count } : null;
}

/**
 * @param {object} bot - the mineflayer bot
 * @param {object} [options]
 * @param {number} [options.stepTimeoutMs] - how long one put or take gets
 * @param {number} [options.settleMs] - a pause after each put or take, for the server's answer to land
 * @param {number} [options.openSettleMs] - a pause after a furnace opens, before its slots are read
 * @param {(ms: number) => Promise<void>} [options.wait]
 */
export function furnaceHands(bot, { stepTimeoutMs = 4000, settleMs = 150, openSettleMs = 400,
    wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
    const itemId = name => {
        const id = bot.registry?.itemsByName?.[name]?.id;
        if (id === undefined) throw new Error(`there is no item called ${name}`);
        return id;
    };
    // Outside the action: what a stopped action asks of the bot is refused (guardBotActions), and the window it
    // had open has to be shut all the same. Never a window opened since: only the one it is given.
    const shut = window => {
        if (!window || bot.currentWindow !== window) return;
        withoutAction(() => {
            try { Promise.resolve(bot.closeWindow(window)).catch(() => { /* already gone */ }); }
            catch { /* already gone */ }
        });
    };

    return {
        /**
         * Opens a furnace. Gives `{furnace}`, or `{problem}`, a sentence saying why not. Never hangs and never
         * leaves a window open behind it.
         * @param {object} block - the furnace, as the bot knows it
         */
        async open(block) {
            // Stopped, it leaves alone whatever window the next action has open by now.
            if (bot.interrupt_code) return { problem: 'I was interrupted' };
            // A window some other code left open makes this one never arrive.
            shut(bot.currentWindow);
            let window;
            try { window = await opening(bot, () => bot.openFurnace(block)); }
            catch (error) {
                if (bot.interrupt_code) return { problem: 'I was interrupted' };
                shut(bot.currentWindow); // what opened isn't a furnace's
                const message = error?.message ?? String(error);
                return { problem: /windowOpen/.test(message) ? 'it did not open' : message };
            }
            // What a furnace holds can come just after it opens: read at once, a busy furnace may look empty.
            if (openSettleMs > 0) await wait(openSettleMs);
            return { furnace: handle(window) };
        },
    };

    function handle(window) {
        let closed = false;
        const step = async (promise, what) => {
            try { await within(promise, stepTimeoutMs, what); }
            catch (error) { if (!error?.late) throw error; }
            if (settleMs > 0) await wait(settleMs);
        };
        return {
            /** What is in each slot now: `{input, fuel, output}`, each `{name, count}` or null. */
            slots: () => ({ input: stackIn(window, 'input'), fuel: stackIn(window, 'fuel'), output: stackIn(window, 'output') }),

            /**
             * Puts up to `count` of an item from the bot's inventory into the input or the fuel slot. Gives
             * how many went in: what the slot gained, or what left the bot's hands when that is more (fuel
             * that caught as it went in).
             * @param {'input'|'fuel'} which
             */
            async put(which, name, count) {
                if (!(count > 0)) return 0;
                const before = stackIn(window, which);
                if (before && before.name !== name) return 0;
                const inSlot = () => { const now = stackIn(window, which); return now?.name === name ? now.count : 0; };
                const slotBefore = before?.count ?? 0;
                const handsBefore = carried(bot, window, name);
                const moved = () => {
                    const bySlot = inSlot() - slotBefore;
                    const handsNow = carried(bot, window, name);
                    const byHands = handsBefore === null || handsNow === null ? 0 : Math.min(count, handsBefore - handsNow);
                    return Math.max(0, bySlot, byHands);
                };
                // A stack at a time, counted after each: a click the server refuses moves nothing.
                for (let tries = 0; tries < 4 && moved() < count; tries++) {
                    const left = count - moved();
                    const first = bot.inventory?.items?.().find(item => item.name === name)?.count ?? left;
                    const was = moved();
                    try { await step(window[PUT[which]](itemId(name), null, Math.min(left, first)), `the ${which} did not go in`); }
                    catch (error) { console.warn(`[smelting] Putting ${left} ${name} in the furnace:`, error?.message ?? error); }
                    if (moved() === was) break;
                }
                return moved();
            },

            /** How many more of an item fit in the bot's bag. */
            room: name => roomFor(bot, window, name),

            /**
             * Takes what is in one slot into the bot's inventory, or as much of it as there is room for: the
             * rest stays in the slot. Gives `{name, count}` of what came out, read from the slot, or null when
             * nothing did.
             * @param {'input'|'fuel'|'output'} which
             */
            async take(which) {
                const before = stackIn(window, which);
                const room = before ? roomFor(bot, window, before.name) : 0;
                if (room === 0) return null;
                // Mineflayer picks the whole stack up and throws what doesn't fit on the ground, one that was done
                // since the slot was read included. So with less room than a stack it is a shift click, which moves
                // what fits and leaves the rest.
                const take = () => (room < 64 ? bot.clickWindow(SLOT[which], 0, 1) : window[TAKE[which]]());
                try { await step(take(), `the ${which} did not come out`); }
                catch (error) { console.warn(`[smelting] Taking the furnace's ${which}:`, error?.message ?? error); }
                const after = stackIn(window, which);
                const count = before.count - (after?.name === before.name ? after.count : 0);
                return count > 0 ? { name: before.name, count } : null;
            },

            /**
             * Takes up to `count` out of one slot, leaving the rest: the bot's own share of fuel that was
             * partly someone else's. Gives how many came out.
             */
            async takeSome(which, count) {
                const before = stackIn(window, which);
                if (!before || !(count > 0)) return 0;
                if (count >= before.count) return (await this.take(which))?.count ?? 0;
                // A part of a stack can't be taken in one call: take it all, then put the rest back.
                const took = await this.take(which);
                if (!took) return 0;
                const back = await this.put(which, took.name, took.count - count);
                return took.count - back;
            },

            close() {
                if (closed) return;
                closed = true;
                shut(window);
            },
        };
    }
}
