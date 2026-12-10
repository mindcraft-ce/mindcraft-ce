/**
 * Bot-fed chunk forwarding: `POST /chunk_raw` plus the seen ledger in one module.
 *
 * Chunks come from a source (see the `source` option of `Feed`). The default one,
 * `LoadedColumns`, is the columns the server has sent the bot: it reads
 * `bot.world.getColumn` and listens to `chunkColumnLoad` / `chunkColumnUnload` /
 * `blockUpdate`. Nothing in a source's signal awaits the network: added columns are
 * queued, changes are debounced into the same queue, and a small pump serialises at
 * most 4 chunks per turn (a chunk the source no longer has is skipped).
 *
 * Contract (cartography-service docs/CONTRACT.md, `POST /chunk_raw`): see
 * loaded_columns.js for how the default source encodes a column.
 *
 * Dimensions: every queued chunk carries the dimension the bot was in when it was
 * queued, and each request carries that dimension (one dimension per request). An
 * entry whose dimension no longer matches the bot's current world is dropped, not
 * serialised: after a portal trip its column is gone, and reading the same
 * coordinates now would send another dimension's blocks. Events that arrive while
 * the dimension is unknown are not forwarded (the service would read a missing
 * dimension as the overworld).
 *
 * Failure is always non-fatal: a failed batch is retried once, a second failure
 * drops it and sets the resync flag, and at most one warning is printed a minute.
 */
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import settings from '../settings.js';
import { getServiceUrl, serviceHeaders, getDimension } from './service.js';
import { SeenReporter } from './seen.js';
import { LoadedColumns } from './loaded_columns.js';

const gzip = promisify(zlib.gzip);

const MAX_QUEUE = 4096;
const BATCH = 4;
const MAX_INFLIGHT = 2;
const DEBOUNCE_MS = 2000;
const MAX_DELAY_MS = 10000;
const REFORWARD_MS = 5000;
const TICK_MS = 1000;
const TIMEOUT_MS = 5000;
const GZIP_OVER = 8192;
const WARN_EVERY_MS = 60000;

function cfg(agent, key, fallback) {
    return agent?.prompter?.profile?.[key] ?? settings[key] ?? fallback;
}

/** Queue / debounce key: one entry per dimension and chunk. */
function entryKey(dimension, cx, cz) {
    return `${dimension}|${cx},${cz}`;
}

export class Feed {
    /**
     * @param {object} agent
     * @param {object} [options]
     * @param {object} [options.source] - where the chunks come from; `LoadedColumns` (the columns
     *   the server has sent the bot) when not given. The seen ledger asks the same source which
     *   columns there are. A source has three methods, each given the bot it serves:
     *   - `serialize(bot, cx, cz)`: the column as one entry of `POST /chunk_raw`'s `chunks`
     *     (`{ cx, cz, min_y, height, sections, biomes? }`), or null to send nothing for it.
     *   - `columns(bot)`: the columns it holds in the bot's current dimension, as `[cx, cz]`
     *     pairs, or null when it can't tell.
     *   - `watch(bot, signal)`: called once per attach; from then on the source calls
     *     `signal(event, cx, cz)` with `'added'` when it starts holding a column (queued at once),
     *     `'changed'` when a column it holds changed (queued after a quiet spell) and
     *     `'dropped'` when it no longer holds one. Signals for a bot the feed has since left
     *     are ignored. Return a function that unsubscribes from the source.
     */
    constructor(agent, { fetchImpl = null, now = () => Date.now(), seen = null, source = null } = {}) {
        this.agent = agent;
        this.fetchImpl = fetchImpl;
        this.now = now;
        this.source = source ?? new LoadedColumns();
        this.seen = seen ?? new SeenReporter(agent, { source: this.source });
        this.bot = null;
        this.detach = null;
        this.queue = new Map();     // "dimension|cx,cz" -> {cx, cz, dimension, attempts}
        this.dirty = new Map();     // "dimension|cx,cz" -> {cx, cz, dimension, first, last}
        this.lastSent = new Map();  // "dimension|cx,cz" -> timestamp
        this.loadedIn = new Map();  // "cx,cz" -> dimension the source's column was added in
        this.inflight = 0;
        this.resync = false;
        this.timer = null;
        this.resyncTimer = null;
        this.warnAt = 0;
        this.pumpScheduled = false;
        this.sent = 0;
        this.failed = 0;
        this.dropped = 0;           // queued chunks discarded because the bot left their dimension
    }

    enabled() {
        if (cfg(this.agent, 'cartography_enabled', false) === false)
            return false;
        return cfg(this.agent, 'topography_feed', 'bot') !== 'off';
    }

    /** The bot's current dimension (`minecraft:<name>`), or null while unknown. */
    currentDimension() {
        return getDimension({ bot: this.bot });
    }

    attach(bot, seen = null) {
        this.stop();
        this.bot = bot;
        if (seen)
            this.seen = seen;
        if (!this.seen)
            throw new Error('Feed needs a SeenReporter');
        const feedOn = this.enabled();
        // One module watches the source; the reporter still owns the heartbeat,
        // respawn rescan and the POST /seen batches, and asks the same source
        // for its rescans. With the feed off, the reporter watches the source
        // itself, exactly as it does on its own.
        this.seen.attach(bot, { chunkEvents: !feedOn, source: this.source });
        if (!feedOn) return;
        let unwatch;
        const onRespawn = () => {
            if (this.detach !== detach) return;
            try { this._dropStale(); } catch { /* never throw from an event */ }
            this.resync = true;
            this._resyncSoon();
        };
        const onEnd = () => {
            if (this.detach === detach) this.stop();
        };
        const detach = () => {
            bot.removeListener('respawn', onRespawn);
            bot.removeListener('end', onEnd);
            unwatch?.();
        };
        this.detach = detach;
        unwatch = this.source.watch(bot, (event, cx, cz) => {
            if (this.detach !== detach) return;
            try { this._onSignal(event, cx, cz); } catch { /* never throw from an event */ }
        });
        bot.on('respawn', onRespawn);
        bot.on('end', onEnd);
        this.timer = setInterval(() => {
            try { this._tick(); } catch { /* never throw */ }
        }, TICK_MS);
        this.timer.unref?.();
        this.resync = true;
        this._resyncSoon();
    }

    stop() {
        const detach = this.detach;
        this.detach = null;
        this.bot = null;
        detach?.();
        this.seen?.stop?.();
        if (this.timer) { clearInterval(this.timer); this.timer = null; }
        if (this.resyncTimer) { clearTimeout(this.resyncTimer); this.resyncTimer = null; }
        this.queue.clear();
        this.dirty.clear();
        this.loadedIn.clear();
    }

    /** One signal from the source: a column it holds was added, changed or dropped. */
    _onSignal(event, cx, cz) {
        if (event === 'added') {
            const dimension = this.currentDimension();
            if (!dimension) return; // nothing to label it with; the next resync picks it up
            this.loadedIn.set(`${cx},${cz}`, dimension);
            this.seen.addChunk(cx, cz, dimension);
            this._enqueue(cx, cz, dimension);
        } else if (event === 'changed') {
            this._markDirty(cx, cz, this.currentDimension());
        } else if (event === 'dropped') {
            const coord = `${cx},${cz}`;
            // The column has left the source, whichever dimension it was queued in.
            this._dropCoord(coord);
            const dimension = this.loadedIn.get(coord) ?? this.currentDimension();
            this.loadedIn.delete(coord);
            if (dimension) this.seen.removeChunk(cx, cz, dimension);
        }
    }

    /** Forget queued and debounced work for one chunk position, in every dimension. */
    _dropCoord(coord) {
        for (const map of [this.queue, this.dirty]) {
            for (const [key, entry] of [...map]) {
                if (`${entry.cx},${entry.cz}` === coord) map.delete(key);
            }
        }
    }

    /** Drop queued and debounced chunks of any dimension other than the bot's current one. */
    _dropStale() {
        const dimension = this.currentDimension();
        for (const map of [this.queue, this.dirty]) {
            for (const [key, entry] of [...map]) {
                if (entry.dimension === dimension) continue;
                map.delete(key);
                if (map === this.queue) this.dropped++;
            }
        }
        for (const [coord, dim] of [...this.loadedIn]) {
            if (dim !== dimension) this.loadedIn.delete(coord);
        }
    }

    _resyncSoon() {
        // Give a freshly spawned bot a moment to populate its columns.
        if (this.resyncTimer) clearTimeout(this.resyncTimer);
        this.resyncTimer = setTimeout(() => {
            this.resyncTimer = null;
            try { this._resync(); } catch { /* never throw */ }
        }, 1500);
        this.resyncTimer.unref?.();
    }

    _resync() {
        if (!this.enabled()) return;
        this.resync = true;
        this._dropStale();
        const dimension = this.currentDimension();
        const columns = dimension ? this.source.columns(this.bot) ?? [] : [];
        for (const [cx, cz] of columns) {
            if (Number.isFinite(cx) && Number.isFinite(cz)) {
                this.loadedIn.set(`${cx},${cz}`, dimension);
                this.queue.set(entryKey(dimension, cx, cz), { cx, cz, dimension, attempts: 0 });
            }
        }
        // A replace:true seen report is the matching ledger resync.
        this.seen?._heartbeat?.().catch?.(() => {});
        this._pump();
    }

    _markDirty(cx, cz, dimension) {
        if (!dimension || !Number.isFinite(cx) || !Number.isFinite(cz)) return;
        const key = entryKey(dimension, cx, cz);
        const now = this.now();
        const entry = this.dirty.get(key);
        if (entry) entry.last = now;
        else this.dirty.set(key, { cx, cz, dimension, first: now, last: now });
    }

    _enqueue(cx, cz, dimension) {
        if (!this.enabled() || !dimension) return;
        const key = entryKey(dimension, cx, cz);
        const now = this.now();
        if (now - (this.lastSent.get(key) ?? -Infinity) < REFORWARD_MS) return;
        if (this.queue.has(key)) return;
        if (this.queue.size >= MAX_QUEUE) {
            const oldest = this.queue.keys().next().value;
            if (oldest !== undefined) this.queue.delete(oldest);
            this.resync = true;
        }
        this.queue.set(key, { cx, cz, dimension, attempts: 0 });
        this._pump();
    }

    _tick() {
        const now = this.now();
        for (const [key, entry] of [...this.dirty]) {
            if (now - entry.last >= DEBOUNCE_MS || now - entry.first >= MAX_DELAY_MS) {
                // A chunk sent less than REFORWARD_MS ago keeps its change pending here, and is sent
                // on the first tick after that, so the map still gets the change.
                if (now - (this.lastSent.get(key) ?? -Infinity) < REFORWARD_MS) continue;
                this.dirty.delete(key);
                this._enqueue(entry.cx, entry.cz, entry.dimension);
            }
        }
        this._pump();
    }

    _pump() {
        if (this.pumpScheduled) return;
        if (!this.enabled() || !this.bot || this.inflight >= MAX_INFLIGHT || this.queue.size === 0) return;
        this.pumpScheduled = true;
        setImmediate(() => {
            this.pumpScheduled = false;
            this._sendBatch().catch(() => { /* never throws into the bot */ });
        });
    }

    async _sendBatch() {
        if (!this.bot || this.inflight >= MAX_INFLIGHT || this.queue.size === 0) return;
        const attachment = this.detach;
        // Count the whole batch, including serialisation and gzip, so a burst of chunk loads cannot
        // start more concurrent batches than MAX_INFLIGHT while earlier ones are still compressing.
        this.inflight++;
        try {
            // One dimension per request: the bot's current one. An entry queued in any other
            // dimension has lost its column, so it is dropped rather than read from this world.
            const dimension = this.currentDimension();
            const batch = [];
            for (const [key, entry] of this.queue) {
                if (batch.length >= BATCH) break;
                this.queue.delete(key);
                if (!dimension || entry.dimension !== dimension) {
                    this.dropped++;
                    continue;
                }
                batch.push(entry);
            }
            if (batch.length === 0) return;
            // Serialised synchronously, before any await, from the world of `dimension`.
            const chunks = [];
            for (const entry of batch) {
                try {
                    const payload = this.serialize(entry.cx, entry.cz);
                    if (payload) chunks.push(payload);
                } catch { /* skip a chunk that cannot be serialised */ }
            }
            if (chunks.length === 0) return;
            const body = JSON.stringify({
                agent: this.agent.name,
                dimension,
                format: 1,
                chunks,
            });
            let raw = Buffer.from(body, 'utf8');
            const headers = serviceHeaders({ 'Content-Type': 'application/json' }, this.agent);
            if (raw.length > GZIP_OVER) {
                raw = await gzip(raw);
                headers['Content-Encoding'] = 'gzip';
            }
            if (this.detach !== attachment) return;
            try {
                const doFetch = this.fetchImpl ?? globalThis.fetch;
                const response = await doFetch(`${getServiceUrl(this.agent)}/chunk_raw`, {
                    method: 'POST',
                    headers,
                    body: raw,
                    signal: AbortSignal.timeout(TIMEOUT_MS),
                });
                if (this.detach !== attachment) return;
                if (!response.ok)
                    throw new Error(`HTTP ${response.status}`);
                this.sent += batch.length;
                const now = this.now();
                for (const entry of batch) {
                    this.lastSent.set(entryKey(entry.dimension, entry.cx, entry.cz), now);
                    if (this.lastSent.size > 20000) {
                        const oldest = this.lastSent.keys().next().value;
                        if (oldest !== undefined) this.lastSent.delete(oldest);
                    }
                }
                if (this.resync) {
                    // first success after a failure: everything loaded is re-sent
                    this.resync = false;
                    this.seen?._heartbeat?.().catch?.(() => {});
                }
            } catch (error) {
                if (this.detach === attachment) this._onFailure(batch, error);
            }
        } finally {
            this.inflight--;
            if (this.queue.size > 0) this._pump();
        }
    }

    _onFailure(batch, error) {
        this.failed++;
        let retry = false;
        for (const entry of batch) {
            const key = entryKey(entry.dimension, entry.cx, entry.cz);
            if ((entry.attempts ?? 0) < 1) {
                entry.attempts = (entry.attempts ?? 0) + 1;
                this.queue.set(key, entry);
                retry = true;
            }
        }
        this.resync = true;
        const now = this.now();
        if (now - this.warnAt >= WARN_EVERY_MS) {
            this.warnAt = now;
            console.warn(`[topography] chunk feed unavailable (${error?.message ?? error}); map updates will resync`);
        }
        if (retry) this._pump();
    }

    /** One column as `POST /chunk_raw` takes it, from the source; null to skip it. */
    serialize(cx, cz) {
        return this.source.serialize(this.bot, cx, cz);
    }
}
