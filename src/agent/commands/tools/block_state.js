import { Vec3 } from 'vec3';
import BaseTool from '../base_tool.js';
import Property from '../property.js';
import { isAir, normalizeMinecraftName } from '../../../utils/mcdata.js';
import { worldQueries } from '../../library/world_queries.js';

const coordinate = name => new Property(name, `Block ${name.toUpperCase()} coordinate.`, 'integer', true);

// Blocks are read through world.js's provider, so under fair play (docs/fair-play.md) a spot the bot hasn't
// seen comes back as unseen, not as the block the server sent. With fair play off it is the live block.
export function blockSnapshot(bot, pos) {
    const block = worldQueries(bot).believedAt(bot, pos);
    const position = {x: pos.x, y: pos.y, z: pos.z};
    if (!block) return worldQueries(bot).whyNoBlock(bot, pos) === 'unseen' ? {position, loaded: false, seen: false} : {position, loaded: false};
    return {position, loaded: true, name: block.name,
        properties: typeof block.getProperties === 'function' ? block.getProperties() : {}};
}

class InspectBlock extends BaseTool {
    constructor() { super('inspectBlock', 'Inspect the exact name and block-state properties at a coordinate. Use for diagnosing construction, stairs and doors; unloaded or unseen spots are reported explicitly.', [coordinate('x'), coordinate('y'), coordinate('z')], false); }
    execute(agent, x, y, z) { return JSON.stringify(blockSnapshot(agent.bot, new Vec3(x, y, z))); }
}

class InspectBlocks extends BaseTool {
    constructor() { super('inspectBlocks', 'Inspect a specific block type and its state properties in a small building area, e.g. check oak_stairs facing. Never use this tool to observe, classify or scan terrain; use visual observation or terrain tools instead. Requires an exact block type.',
        [coordinate('x'), coordinate('y'), coordinate('z'), new Property('radius', 'Radius in blocks, integer 0 to 4 (default 2).', 'integer'), new Property('type', 'Required exact block name, e.g. oak_stairs.', 'string', true), new Property('limit', 'Optional maximum returned matches (1-729); use offset to continue.', 'integer'), new Property('offset', 'Optional number of matches to skip (default 0).', 'integer')], false); }
    execute(agent, x, y, z, radius = 2, type, limit = 729, offset = 0) {
        if (radius < 0 || radius > 4) throw new Error('Radius must be between 0 and 4.');
        // Same names placeBlockAt accepts, e.g. minecraft:oak_stairs.
        type = normalizeMinecraftName(type);
        if (typeof type !== 'string' || !/^[a-z0-9_]+$/.test(type)) throw new Error('Specify an exact block type, e.g. oak_stairs.');
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 729 || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid limit or offset.');
        const blocks = []; let unloaded = 0, unseen = 0, total = 0;
        for (let dx = -radius; dx <= radius; dx++) for (let dy = -radius; dy <= radius; dy++) for (let dz = -radius; dz <= radius; dz++) {
            const block = blockSnapshot(agent.bot, new Vec3(x + dx, y + dy, z + dz));
            if (block.seen === false) unseen++;
            else if (!block.loaded) unloaded++;
            else if (block.name === type) { if (total >= offset && blocks.length < limit) blocks.push(block); total++; }
        }
        return JSON.stringify({blocks, unloaded, ...(unseen ? {unseen} : {}), center:{x,y,z}, radius, total, offset, truncated: offset + blocks.length < total, nextOffset: offset + blocks.length < total ? offset + blocks.length : null});
    }
}

class InspectBuilding extends BaseTool {
    constructor() {
        const bound = name => new Property(name, `Inclusive ${name} coordinate.`, 'integer', true);
        super('inspectBuilding', 'Batch inspect a bounded building volume with many block types and states. Returns compact layers and a palette, including air and unloaded or unseen cells. Use for walls, floors, roof, stairs and doors, not for terrain observation. Max 16 blocks per axis and 4096 cells.',
            [...['minX','minY','minZ','maxX','maxY','maxZ'].map(bound), new Property('detail', 'summary for counts or grid for full spatial detail (default).', 'string')], false);
    }
    execute(agent, minX, minY, minZ, maxX, maxY, maxZ, detail = 'grid') {
        if (!['grid','summary'].includes(detail)) throw new Error('detail must be summary or grid.');
        const sizes = [maxX-minX+1, maxY-minY+1, maxZ-minZ+1];
        if (sizes.some(size => !Number.isSafeInteger(size) || size < 1 || size > 16) || sizes[0]*sizes[1]*sizes[2] > 4096)
            throw new Error('Invalid building bounds: use inclusive min/max, at most 16 blocks per axis and 4096 cells.');
        const palette = [{name:'air'}, {unloaded:true}], keys = new Map([['air', 0], ['unloaded', 1]]);
        let unseenEntry = null;
        const counts = [0, 0], layers = [];
        for (let y=minY; y<=maxY; y++) {
            const rows = [];
            for (let z=minZ; z<=maxZ; z++) {
                const row = [];
                for (let x=minX; x<=maxX; x++) {
                    const snapshot = blockSnapshot(agent.bot, new Vec3(x,y,z));
                    let entry, key;
                    if (snapshot.seen === false) { entry=unseenEntry ??= {unseen:true}; key='unseen'; }
                    else if (!snapshot.loaded) { entry=palette[1]; key='unloaded'; }
                    else if (isAir(snapshot.name)) { entry=palette[0]; key='air'; }
                    else {
                        entry={name:snapshot.name, properties:snapshot.properties};
                        key=JSON.stringify(entry);
                    }
                    if (!keys.has(key)) {
                        // 128 block states, not counting the air and unloaded entries.
                        if (palette.length - 2 >= 128) throw new Error('More than 128 distinct block states in this area; inspect a smaller building region.');
                        keys.set(key,palette.length); palette.push(entry); counts.push(0);
                    }
                    const id=keys.get(key); counts[id]++; row.push(id.toString(36));
                }
                rows.push(row.join(' '));
            }
            layers.push({y,rows});
        }
        return JSON.stringify({bounds:{minX,minY,minZ,maxX,maxY,maxZ}, format:'Each layer is y; rows advance z from minZ; space-separated base36 palette IDs advance x from minX.',
            palette:palette.map((entry,id)=>({id:id.toString(36),...entry,count:counts[id]})), ...(detail === 'summary' ? {} : {layers})});
    }
}

export const inspectBlock = new InspectBlock();
export const inspectBlocks = new InspectBlocks();
export const inspectBuilding = new InspectBuilding();
