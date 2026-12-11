// Recognize only complete inspectBuilding grid results, never arbitrary tool text.
export function parseBuildingSnapshot(content) {
    try {
        const value = JSON.parse(content);
        if (value && value.bounds && Array.isArray(value.palette) && Array.isArray(value.layers)) return value;
    } catch { /* Not a complete inspection. */ }
    return null;
}

export function buildingSnapshotSummary(snapshot) {
    const states = snapshot.palette.filter(entry => entry.count > 0).sort((a,b) => b.count - a.count);
    return JSON.stringify({historical_snapshot:'Historical inspection; later changes may have made it stale. Reinspect for the current structure.',
        bounds:snapshot.bounds, states:states.slice(0,8), omitted_states:Math.max(0,states.length-8)});
}
