// Stuck recovery inside a routed trip: the trip sets `agent.actions.handlesStuck` so Mindcraft's `unstuck`
// mode stands aside, watches the same ProgressTracker with the same 20 s threshold, moves away and
// re-plans (at most twice per trip), and hands stuck handling back to the mode at its caps by clearing the
// flag. Fake bot, fake clock, no action runtime.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { routedTravel, routeOrNull, MAX_UNSTUCK_RESUMES, UNSTUCK_REPEAT_RADIUS, UNSTUCK_MOVE_AWAY } from '../src/agent/library/route_travel.js';
import { ProgressTracker } from '../src/agent/progress.js';

function stepRoute({ step = 40, ground = 70 } = {}) {
    const calls = [];
    const fn = async (agent, from, to) => {
        calls.push({ from: { ...from }, to });
        const dx = to.x - from.x, dz = to.z - from.z;
        const dist = Math.hypot(dx, dz);
        const n = Math.max(1, Math.ceil(dist / step));
        const waypoints = [];
        for (let i = 1; i < n; i++) waypoints.push({ x: Math.round(from.x + dx * i / n), y: ground, z: Math.round(from.z + dz * i / n), kind: 'leg' });
        waypoints.push({ x: to.x, y: ground, z: to.z, kind: 'target' });
        return { status: 'complete', distance: Math.round(dist), remaining: 0, target: { x: to.x, z: to.z, y: ground, known: true },
            waypoints, bridges: [], detours: [] };
    };
    fn.calls = calls;
    return fn;
}

/**
 * `script` says what each goTo call does: 'walk' (arrive at once), 'stuck' (no movement while the clock runs
 * on, until the pathfinder is stopped), 'throw'. Calls past the end of the script walk.
 */
function setup({ script = [], modeOn = true, moveAway = null, profile = {}, progress = true } = {}) {
    let clock = 0;
    const events = [];
    const bot = new EventEmitter();
    Object.assign(bot, {
        username: 'Bot', health: 20, food: 20, time: { timeOfDay: 1000, isDay: true }, players: {}, entities: {}, output: '', interrupt_code: false,
        entity: { position: { x: 0, y: 64, z: 0 } }, game: { dimension: 'minecraft:overworld' },
        world: { getColumn: () => null },
    });
    let stopLeg = null;
    bot.pathfinder = { stop: () => stopLeg?.() };
    bot.modes = { isOn: name => name === 'unstuck' && modeOn };
    const tracker = new ProgressTracker(() => clock);
    // the action manager's stuck flag, recording each set and clear
    let handlesStuck = null;
    const actions = {
        progress: tracker,
        get handlesStuck() { return handlesStuck; },
        set handlesStuck(value) { events.push(value ? 'claim' : 'release'); handlesStuck = value; },
    };
    const agent = { name: 'Bot', bot, prompter: { profile: { cartography_enabled: true, topography_routing: true, ...profile } },
        actions: progress ? actions : undefined };
    const goCalls = [];
    const goTo = async (b, x, y, z) => {
        const kind = script[goCalls.length] ?? 'walk';
        goCalls.push({ x, z, kind, claimed: Boolean(agent.actions?.handlesStuck) });
        if (kind === 'throw') throw new Error('pathfinder exploded');
        if (kind === 'stuck') {
            return await new Promise(resolve => {
                const timer = setInterval(() => { clock += 25000; }, 2);
                stopLeg = () => { clearInterval(timer); stopLeg = null; resolve(false); };
            });
        }
        Object.assign(b.entity.position, { x, y, z });
        return true;
    };
    const moves = [];
    const deps = {
        fetchRoute: stepRoute(), goTo, now: () => clock, sleep: async () => {}, nearbyPlaces: () => [],
        settlementInside: async () => null, log: () => {}, watchIntervalMs: 5, legTimeoutMs: 2000, moveAwayTimeoutMs: 50,
        moveAway: moveAway ?? (async (b, distance) => {
            moves.push({ ...b.entity.position });
            events.push('moveAway');
            b.entity.position.x += distance;   // a few blocks: still within UNSTUCK_REPEAT_RADIUS of the stuck spot
            return true;
        }),
    };
    return { agent, bot, deps, events, goCalls, moves, tracker, actions };
}

const run = (s, target = { x: 200, y: 70, z: 0 }) => routedTravel(s.agent, target, { closeness: 2, deps: s.deps });
const logs = t => {
    const lines = [];
    t.mock.method(console, 'log', (...args) => lines.push(args.join(' ')));
    return lines;
};

test('stuck mid-leg: moves away, re-plans from the new spot in the same trip, and arrives', async t => {
    const lines = logs(t);
    const s = setup({ script: ['walk', 'stuck'] });
    const result = await run(s);
    assert.equal(result.status, 'ok');
    assert.match(result.text, /resumed after getting stuck/);
    assert.equal(s.moves.length, 1);
    assert.deepEqual(s.events, ['claim', 'moveAway', 'release']);
    assert.equal(s.actions.handlesStuck, null);
    const replan = s.deps.fetchRoute.calls.find(c => c.from.x === 40 + UNSTUCK_MOVE_AWAY);
    assert.ok(replan, 're-planned from where the bot moved to');
    assert.ok(s.goCalls.every(c => c.claimed), 'the flag stays set while the trip walks');
    assert.ok(lines.some(l => l.includes(`[route] unstuck: resume 1/${MAX_UNSTUCK_RESUMES}`)));
    assert.ok(lines.some(l => l.includes('[route] unstuck: resuming the trip to (200,0)')), 'the line the probe counts');
});

test(`after ${MAX_UNSTUCK_RESUMES} recoveries the next stuck hands back to the unstuck mode`, async t => {
    const lines = logs(t);
    const s = setup({ script: ['stuck', 'walk', 'stuck', 'walk', 'stuck'] });
    const result = await run(s, { x: 400, y: 70, z: 0 });
    assert.equal(s.moves.length, MAX_UNSTUCK_RESUMES);
    assert.deepEqual(s.events, ['claim', 'moveAway', 'moveAway', 'release']);
    assert.ok(lines.some(l => l.includes('[route] unstuck: hand back (resume cap)')));
    // no mode in this fake to take over, so the trip simply carries on unwatched
    assert.equal(result.status, 'ok');
    assert.match(result.text, /resumed after getting stuck \(2 times\)/);
    assert.ok(s.goCalls.at(-1).claimed === false);
});

test(`stuck again within ${UNSTUCK_REPEAT_RADIUS} blocks of an earlier stuck spot hands back`, async t => {
    const lines = logs(t);
    const s = setup({ script: ['stuck', 'stuck'] });
    await run(s);
    assert.equal(s.moves.length, 1);
    assert.deepEqual(s.events, ['claim', 'moveAway', 'release']);
    assert.ok(lines.some(l => l.includes('[route] unstuck: hand back (stuck again at the same spot)')));
});

test('with the unstuck mode off the flag is never set and the trip does no recovery (stock)', async () => {
    const s = setup({ script: ['stuck', 'stuck'], modeOn: false });
    s.deps.legTimeoutMs = 30;
    const result = await run(s);
    assert.equal(result.status, 'blocked');
    assert.deepEqual(s.events, []);
    assert.equal(s.moves.length, 0);
});

test('without a progress tracker the flag is never set', async () => {
    const s = setup({ progress: false });
    assert.equal((await run(s)).status, 'ok');
    assert.deepEqual(s.events, []);
});

test('routing off or a near loaded target: plain pathfinding, the flag is never set', async () => {
    const off = setup({ profile: { topography_routing: false } });
    assert.equal(await run(off), null);
    const near = setup();
    near.bot.world.getColumn = () => ({});
    assert.equal(await run(near, { x: 30, y: 70, z: 0 }), null);
    assert.deepEqual([...off.events, ...near.events], []);
});

test('a move-away that never finishes is bounded and the trip goes on', async t => {
    logs(t);
    const s = setup({ script: ['stuck'], moveAway: () => new Promise(() => {}) });
    const result = await run(s);
    assert.equal(result.status, 'ok');
    assert.deepEqual(s.events, ['claim', 'release']);
});

test('a crash during the trip clears the flag (and falls back to plain pathfinding)', async t => {
    t.mock.method(console, 'warn', () => {});
    const s = setup({ script: ['walk', 'throw'] });
    const result = await routeOrNull(s.agent, { x: 200, y: 70, z: 0 }, { closeness: 2, deps: s.deps });
    assert.equal(result, null);
    assert.deepEqual(s.events, ['claim', 'release']);
    assert.equal(s.actions.handlesStuck, null);
});

test('an interruption during recovery stops the trip: no further requests, flag cleared', async t => {
    logs(t);
    const s = setup({ script: ['stuck'], moveAway: async b => { b.interrupt_code = true; } });
    const result = await run(s);
    assert.equal(result.status, 'cancelled');
    assert.equal(s.deps.fetchRoute.calls.length, 1);
    assert.equal(s.goCalls.length, 1);
    assert.deepEqual(s.events, ['claim', 'release']);
});

test('a failing stuck check hands stuck handling back to the mode at once', async t => {
    t.mock.method(console, 'warn', () => {});
    const s = setup({ script: ['walk'] });
    s.tracker.observe = () => { throw new Error('broken tracker'); };
    s.deps.goTo = async (b, x, y, z) => {
        await new Promise(resolve => setTimeout(resolve, 20));   // long enough for one watcher tick
        Object.assign(b.entity.position, { x, y, z });
        return true;
    };
    const result = await run(s);
    assert.equal(result.status, 'ok');
    assert.deepEqual(s.events, ['claim', 'release']);
});
