import { toolResultText } from '../tool_result.js';

// Only actions whose ok result is guaranteed to mean a real world change; actions that can return
// ok as a no-op (already-placed blocks, already-filled boxes, empty furnaces) rely on inventory or
// explicit result progress instead.
const PROGRESS_ACTIONS = new Set(['breakBlockAt', 'attack', 'attackPlayer']);
const VISITED_TTL_MS = 120000;

function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (value && typeof value === 'object')
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
    return JSON.stringify(value) ?? 'undefined';
}

function stateFingerprint(agent) {
    const items = agent?.bot?.inventory?.items?.();
    if (!Array.isArray(items)) return '';
    const counts = new Map();
    for (const item of items) {
        const name = item?.name;
        if (!name) continue;
        counts.set(name, (counts.get(name) || 0) + (Number(item?.count) || 0));
    }
    return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => `${name}:${count}`).join('|');
}

export class ToolStallGuard {
    constructor(agent, {
        repeatWarn = 3,
        repeatStop = 5,
        cycleWarn = 3,
        cycleStop = 4,
        cycleMaxLength = 4,
        stagnantWarn = 12,
        stagnantStop = 20,
        visitedTtlMs = VISITED_TTL_MS,
        progressActions = PROGRESS_ACTIONS,
        now = Date.now,
    } = {}) {
        this.agent = agent;
        this.repeatWarn = repeatWarn;
        this.repeatStop = repeatStop;
        this.cycleWarn = cycleWarn;
        this.cycleStop = cycleStop;
        this.cycleMaxLength = cycleMaxLength;
        this.stagnantWarn = stagnantWarn;
        this.stagnantStop = stagnantStop;
        this.visitedTtlMs = visitedTtlMs;
        this.progressActions = new Set(progressActions);
        this.now = now;
        this.progress = stateFingerprint(agent);
        this.visited = new Map();
        this.addCurrentPosition();
        this.reset();
    }

    reset() {
        this.repeated = new Map();
        this.warnedRepeats = new Set();
        this.callHistory = [];
        this.warnedCycles = new Set();
        this.stagnant = 0;
        this.stagnantWarned = false;
    }

    addCurrentPosition() {
        const p = this.agent?.bot?.entity?.position;
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return false;
        const cell = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
        const now = this.now();
        const seen = this.visited.get(cell);
        if (seen !== undefined && now - seen <= this.visitedTtlMs) return false;
        this.visited.set(cell, now);
        if (this.visited.size > 2048) this.visited.delete(this.visited.keys().next().value);
        return true;
    }

    hasProgress(call, result) {
        let progressed = false;
        const fingerprint = stateFingerprint(this.agent);
        if (fingerprint !== this.progress) {
            this.progress = fingerprint;
            progressed = true;
        }
        if (this.addCurrentPosition()) progressed = true;
        const broken = Number(result?.broken);
        if (result?.status === 'partial' || result?.progressed === true || (Number.isFinite(broken) && broken > 0)) progressed = true;
        if (result?.status === 'ok' && this.progressActions.has(call?.name)) progressed = true;
        return progressed;
    }

    trailingRepetitions(length) {
        const n = this.callHistory.length;
        if (n < length * 2) return 0;
        const same = (a, b) => {
            for (let i = 0; i < length; i++) if (this.callHistory[a + i] !== this.callHistory[b + i]) return false;
            return true;
        };
        let repetitions = 1;
        let end = n - length;
        while (end >= length && same(end - length, end)) {
            repetitions++;
            end -= length;
        }
        return repetitions;
    }

    cycleKey(length) {
        const block = this.callHistory.slice(-length);
        let best = null;
        for (let shift = 0; shift < length; shift++) {
            const rotated = [...block.slice(shift), ...block.slice(0, shift)].join('\u0001');
            if (best === null || rotated < best) best = rotated;
        }
        return best;
    }

    record(call, result, content = toolResultText(result)) {
        if (result?.status === 'cancelled') return { warning: null, stalled: false, stallKind: null, progressed: false };
        if (this.hasProgress(call, result)) {
            this.reset();
            return { warning: null, stalled: false, stallKind: null, progressed: true };
        }

        let warning = null;
        let stallKind = null;
        const signature = `${call?.name}\n${canonicalJson(call?.arguments ?? {})}`;
        const key = `${signature}\n${result?.status ?? ''}\n${result?.code ?? ''}\n${content}`;
        const count = (this.repeated.get(key) || 0) + 1;
        this.repeated.set(key, count);
        if (count >= this.repeatWarn && !this.warnedRepeats.has(key)) {
            this.warnedRepeats.add(key);
            warning = 'You repeated the same tool call and got the same result without making progress. Do not repeat it again. Take a different concrete action toward the request, or tell the player what is blocking you.';
        }
        if (count >= this.repeatStop) stallKind ??= 'repeat';

        this.callHistory.push(signature);
        if (this.callHistory.length > 64) this.callHistory.shift();
        for (let length = 2; length <= this.cycleMaxLength; length++) {
            const repetitions = this.trailingRepetitions(length);
            if (repetitions === 0) continue;
            if (repetitions >= this.cycleWarn) {
                const cycle = this.cycleKey(length);
                if (!this.warnedCycles.has(cycle) && !warning) {
                    this.warnedCycles.add(cycle);
                    warning = 'You are repeating the same sequence of tool calls without making progress. Do not repeat that cycle again. Take a different concrete action toward the request, or tell the player what is blocking you.';
                }
            }
            if (repetitions >= this.cycleStop) stallKind ??= 'cycle';
        }

        this.stagnant++;
        if (this.stagnant >= this.stagnantWarn && !this.stagnantWarned) {
            this.stagnantWarned = true;
            warning ??= 'You have made several tool calls without making progress. Stop inspecting and take a concrete next action toward the request, or tell the player what is blocking you.';
        }
        if (this.stagnant >= this.stagnantStop) stallKind ??= 'no_progress';
        return { warning, stalled: stallKind !== null, stallKind, progressed: false };
    }
}
