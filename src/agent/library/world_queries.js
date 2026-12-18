// Where world.js gets its block and entity searches from.
//
// Every search in world.js (nearest blocks, nearby entities, the block at a spot) goes through the
// provider below. The default reads the bot directly, exactly as Mindcraft always has. Another module can
// install a different provider, for example one that answers only from what the bot has actually seen,
// and every caller of world.js (commands, skills, modes, prompts) follows without being edited.
//
// The setter lives here rather than in world.js on purpose: world.js is handed to generated code, so a
// setter there would let that code swap the provider back.

const rawQueries = Object.freeze({
    /** Positions of matching blocks, nearest first (mineflayer's findBlocks options). */
    findBlocks: (bot, options) => (typeof bot?.findBlocks === 'function' ? bot.findBlocks(options) : []),
    /** The block at a position, or null. */
    blockAt: (bot, position) => (typeof bot?.blockAt === 'function' ? bot.blockAt(position) : null),
    /**
     * What the bot believes fills a cell: like blockAt, but open space the bot has seen and remembers comes
     * back as air, where blockAt says nothing. Null: never seen. The raw answer is the live block.
     */
    believedAt: (bot, position) => (typeof bot?.blockAt === 'function' ? bot.blockAt(position) : null),
    /** Every entity the bot knows about, itself included. */
    entities: (bot) => Object.values(bot?.entities ?? {}),
    /** The nearest entity (not the bot itself) that matches. */
    nearestEntity: (bot, match) => (typeof bot?.nearestEntity === 'function' ? bot.nearestEntity(match) : null),
    /**
     * Why blockAt has no block for a spot: 'unloaded', no chunk is there, or 'unseen', the bot hasn't seen it.
     * Raw, a missing block is always a chunk that isn't loaded.
     */
    whyNoBlock: (_bot, _position) => 'unloaded',
});

let current = rawQueries;

export function worldQueries() {
    return current;
}

/** Installs a provider; missing methods fall back to the raw ones. Pass null to restore the default. */
export function setWorldQueries(provider) {
    if (!provider) {
        current = rawQueries;
        return;
    }
    const merged = { ...rawQueries, ...provider };
    // A provider that replaces one block reader replaces the other's default too, unless it supplies both.
    if (typeof provider.blockAt === 'function' && typeof provider.believedAt !== 'function')
        merged.believedAt = provider.blockAt;
    if (typeof provider.believedAt === 'function' && typeof provider.blockAt !== 'function')
        merged.blockAt = provider.believedAt;
    current = Object.freeze(merged);
}
