// How worn a tool is.

// Uses left at or under which a tool counts as about to break. The larger of the two: a share of all its uses, so that
// there is time to make another of a tool that lasts long, and never fewer than a handful, for one that doesn't.
export const WORN_USES = 8;
export const WORN_SHARE = 0.05;

/** How many uses an item has left, or null for one that doesn't wear (a block, food, a stick). */
export function usesLeft(item) {
    const max = item?.maxDurability;
    return max ? max - (item.durabilityUsed ?? 0) : null;
}

/** Whether a tool is down to its last few uses. */
export function isWorn(item) {
    const left = usesLeft(item);
    return left !== null && left <= Math.max(WORN_USES, Math.ceil(item.maxDurability * WORN_SHARE));
}
