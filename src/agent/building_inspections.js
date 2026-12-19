// Recognize only complete inspectBuilding grid results, never arbitrary tool text.
// With summaries, a detail:'summary' result (palette without layers) counts too:
// its palette can hold over a hundred states, more than memory should keep.
export function parseBuildingSnapshot(content, {summaries = false} = {}) {
    try {
        const value = JSON.parse(content);
        if (value && value.bounds && Array.isArray(value.palette) && (Array.isArray(value.layers) || (summaries && value.layers === undefined))) return value;
    } catch { /* Not a complete inspection. */ }
    return null;
}

export function buildingSnapshotSummary(snapshot) {
    const states = snapshot.palette.filter(entry => entry.count > 0).sort((a,b) => b.count - a.count);
    return JSON.stringify({historical_snapshot:'Historical inspection; later changes may have made it stale. Reinspect for the current structure.',
        bounds:snapshot.bounds, states:states.slice(0,8), omitted_states:Math.max(0,states.length-8)});
}
