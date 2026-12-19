/**
 * The map feed's default chunk source: the columns the server has sent the bot, read straight from
 * mineflayer's world (`bot.world.getColumn` / `getColumns`), with `chunkColumnLoad`,
 * `chunkColumnUnload` and `blockUpdate` as its change signals. `Feed` (feed.js) describes what a
 * source is; this is the one it uses unless it is given another.
 *
 * Encoding (cartography-service docs/CONTRACT.md, `POST /chunk_raw`): names, not state ids;
 * single-value sections have no `data`; indirect containers are `packed` with their own bit width;
 * direct containers are converted to a local name palette and sent as `u16`. Sections that are
 * entirely air are omitted. Biomes ride along.
 */

const AIR = new Set(['minecraft:air', 'minecraft:cave_air', 'minecraft:void_air']);

export class LoadedColumns {
    constructor() {
        this.names = new Map();     // state id -> name
        this.biomeNames = new Map();
    }

    /** Signals a column the server loaded ('added'), unloaded ('dropped') or changed a block in ('changed'). */
    watch(bot, signal) {
        const listeners = new Map();
        const on = (event, handler) => {
            const listener = (...args) => {
                try { handler(...args); } catch { /* never throw from an event */ }
            };
            listeners.set(event, listener);
            bot.on(event, listener);
        };
        on('chunkColumnLoad', (point) => {
            signal('added', Math.floor(point.x / 16), Math.floor(point.z / 16));
        });
        on('chunkColumnUnload', (point) => {
            signal('dropped', Math.floor(point.x / 16), Math.floor(point.z / 16));
        });
        on('blockUpdate', (oldBlock, newBlock) => {
            if (!newBlock?.position) return;
            if (oldBlock?.stateId === newBlock.stateId) return; // door toggles / fluid levels
            signal('changed', Math.floor(newBlock.position.x / 16), Math.floor(newBlock.position.z / 16));
        });
        return () => {
            for (const [event, listener] of listeners) bot.removeListener(event, listener);
        };
    }

    /** The columns the bot has loaded, as [cx, cz] pairs; null when its world can't list them. */
    columns(bot) {
        const columns = bot?.world?.getColumns?.();
        if (!Array.isArray(columns)) return null;
        const pairs = [];
        for (const column of columns) {
            // mineflayer returns chunk coordinates as strings ("-12"), so coerce before the finite check.
            const cx = Number(column?.chunkX), cz = Number(column?.chunkZ);
            if (Number.isFinite(cx) && Number.isFinite(cz)) pairs.push([cx, cz]);
        }
        return pairs;
    }

    // ---- serialisation (no network, bounded work per chunk) ----
    _blockName(bot, id) {
        if (this.names.has(id)) return this.names.get(id);
        const entry = bot?.registry?.blocksByStateId?.[id];
        const raw = entry?.name;
        const name = raw ? (String(raw).includes(':') ? String(raw) : `minecraft:${raw}`) : `unknown:${id}`;
        this.names.set(id, name);
        if (this.names.size > 50000) this.names.clear();
        return name;
    }

    _biomeName(bot, id) {
        if (this.biomeNames.has(id)) return this.biomeNames.get(id);
        const entry = bot?.registry?.biomes?.[id];
        const raw = entry?.name;
        const name = raw ? (String(raw).includes(':') ? String(raw) : `minecraft:${raw}`) : `unknown:${id}`;
        this.biomeNames.set(id, name);
        return name;
    }

    _containerNames(bot, container) {
        if (container?.value !== undefined)
            return [this._blockName(bot, container.value)];
        if (Array.isArray(container?.palette))
            return container.palette.map(id => this._blockName(bot, id));
        return null; // direct: unknown until read
    }

    _encodeContainer(container, entries, namer, what) {
        if (!container)
            return null;
        // Single value
        if (container.value !== undefined) {
            const name = namer(container.value);
            if (what === 'blocks' && AIR.has(name))
                return null;
            return { palette: [name] };
        }
        // Indirect: its own bit width, palette names + packed data
        if (Array.isArray(container.palette) && container.data) {
            const names = container.palette.map(id => namer(id));
            if (names.every(name => AIR.has(name)) && what === 'blocks')
                return null;
            const bits = container.data.bitsPerValue;
            if (!Number.isFinite(bits) || bits <= 0)
                return { palette: names };
            const data = Buffer.from(container.data.data.buffer, container.data.data.byteOffset, container.data.data.byteLength);
            return {
                palette: names,
                enc: 'packed',
                bits,
                data: data.toString('base64'),
            };
        }
        // Direct: read entries, build a local name palette, send u16 indices
        if (container.data && typeof container.get === 'function') {
            const names = [];
            const indexByName = new Map();
            const indices = new Array(entries);
            let allAir = true;
            for (let i = 0; i < entries; i++) {
                const name = namer(container.get(i));
                let index = indexByName.get(name);
                if (index === undefined) {
                    index = names.length;
                    names.push(name);
                    indexByName.set(name, index);
                }
                indices[i] = index;
                if (!AIR.has(name)) allAir = false;
            }
            if (allAir && what === 'blocks') return null;
            const raw = Buffer.alloc(entries * 2);
            for (let i = 0; i < entries; i++) raw.writeUInt16LE(indices[i], i * 2);
            return { palette: names, enc: 'u16', data: raw.toString('base64') };
        }
        return null;
    }

    /** Serialise one loaded column per the service contract (`POST /chunk_raw`); null when not loaded. */
    serialize(bot, cx, cz) {
        const column = bot?.world?.getColumn?.(cx, cz);
        if (!column || !Number.isFinite(column.minY) || !Number.isFinite(column.worldHeight))
            return null;
        const firstY = column.minY >> 4;
        const sections = [];
        const sectionCount = Math.min(column.sections?.length ?? 0, 64);
        for (let i = 0; i < sectionCount; i++) {
            const container = column.sections[i]?.data;
            const encoded = this._encodeContainer(container, 4096, id => this._blockName(bot, id), 'blocks');
            if (!encoded) continue;
            sections.push({ y: firstY + i, ...encoded });
        }
        const biomes = [];
        const biomeCount = Math.min(column.biomes?.length ?? 0, 64);
        for (let i = 0; i < biomeCount; i++) {
            const container = column.biomes[i]?.data;
            const encoded = this._encodeContainer(container, 64, id => this._biomeName(bot, id), 'biomes');
            if (!encoded) continue;
            biomes.push({ y: firstY + i, ...encoded });
        }
        const chunk = {
            cx, cz,
            min_y: column.minY,
            height: column.worldHeight,
            sections,
        };
        if (biomes.length > 0) chunk.biomes = biomes;
        return chunk;
    }
}
