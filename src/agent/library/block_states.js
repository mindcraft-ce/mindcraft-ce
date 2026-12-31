// Block states as a model writes them after a block's name, the way the game's own commands do: oak_stairs[facing=north].

/** The states in a block type, {} for a type without any, or null when they are written wrong. */
export function statesIn(blockType) {
    const written = /^[^[\]]+(?:\[([a-z0-9_:=, ]*)\])?$/.exec(blockType);
    if (!written) return null;
    const pairs = (written[1] ?? '').split(',').map(pair => pair.trim()).filter(Boolean).map(pair => pair.split('=').map(part => part.trim()));
    return pairs.every(pair => pair.length === 2 && pair[0] && pair[1]) ? Object.fromEntries(pairs) : null;
}

/** The values a state of a block can have, as strings: none for a state the block doesn't have. */
export function stateValues(registry, blockName, key) {
    const state = registry?.blocksByName?.[blockName]?.states?.find(s => s.name === key);
    return state?.values ?? (state?.type === 'bool' ? ['true', 'false']
        : state?.type === 'int' ? Array.from({ length: state.num_values }, (_, i) => String(i)) : []);
}

/** The states of a block that placing it by hand can't be told to give: only stairs are turned (skills.js, placeBlock). */
export function notByHand(blockName, states) {
    return Object.keys(states).filter(key => !blockName.endsWith('_stairs') || !['facing', 'half'].includes(key));
}
