// Who has the bot's hand. The main hand holds one item at a time, and the use button (eat, draw a bow, raise a
// shield) works on what is held, so something that wants to swap the item or press the button while the bot is
// busy asks here first: the hit in passing (combat.js) swaps to a weapon only while the hand is free, and the
// shield reflex (tick_reflexes/reflexes.js) raises the shield only while no other item is in use.
//
// The hand is busy:
//   - while an item is in use: a meal, a drawn bow, a raised shield, or anything else put to use in the main hand
//   - while an action holds a block it is about to place (holdHand)
//   - while a window is open: an equip then moves items through the window's slots, into or out of a chest
//   - while the pathfinder digs or builds with what it holds
//
// What is in use is told here by whoever presses the button: holdHand for a use that has a known end (a meal, a
// bow's draw), and noteItemUse/noteItemRelease from the pipelines over activateItem and deactivateItem
// (body/points.js, where the tick reflexes stand) for every use, including code that presses it directly.
// mineflayer's own bot.usingHeldItem is not enough: it drops at any entity's status packet, while the server keeps
// the item in use.

const hands = new WeakMap(); // bot -> { holds: Map(token -> what), using: null | 'main' | 'off', since }

function handOf(bot) {
    let hand = hands.get(bot);
    if (!hand) hands.set(bot, hand = { holds: new Map(), using: null, since: 0 });
    return hand;
}

// An item put to use in the main hand with no end announced is taken to be in use for this long after
// mineflayer's flag falls: about a bow's full draw, or a meal.
const MAIN_USE_MS = 1700;

/**
 * Marks the hand busy until the returned function is called. `what` says what for: 'eat', 'bow', 'place'.
 * Call the release in a finally.
 */
export function holdHand(bot, what) {
    const holds = handOf(bot).holds;
    const token = Symbol(what);
    holds.set(token, what);
    return () => { holds.delete(token); };
}

/** For the `hand` band of activateItem: an item was put to use, in the off hand (a shield) or the main hand. */
export function noteItemUse(bot, offHand = false) {
    const hand = handOf(bot);
    hand.using = offHand ? 'off' : 'main';
    hand.since = Date.now();
}

/** For the `hand` band of deactivateItem, and whoever ends a use some other way: whatever was in use was let go. */
export function noteItemRelease(bot) {
    const hand = handOf(bot);
    hand.using = null;
    hand.since = 0;
}

/**
 * What the use button is busy with, or null: 'eat', 'bow', 'place' (from holdHand), 'shield' for an item in use
 * in the off hand, 'use' for one in the main hand.
 */
export function itemInUse(bot) {
    const hand = hands.get(bot);
    if (hand) {
        for (const what of hand.holds.values()) return what;
        if (hand.using === 'off') return 'shield';
        if (hand.using === 'main' && (bot.usingHeldItem || Date.now() - hand.since < MAIN_USE_MS)) return 'use';
    }
    // put to use some way nothing here was told of
    if (bot.usingHeldItem && hand?.using !== 'off') return 'use';
    return null;
}

/** Why the item in the main hand should not be swapped right now, or null when the hand is free. */
export function handBusy(bot) {
    const use = itemInUse(bot);
    if (use) return use;
    if (bot.currentWindow) return 'window';
    if (bot.targetDigBlock) return 'digging';
    if (bot.pathfinder?.isBuilding?.()) return 'building';
    return null;
}
