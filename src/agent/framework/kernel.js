// The kernel: what an agent's modules attach through.
//
// One is made per agent. It sets up each module in the order it is given them, tells them when the moments of
// the agent's life come (its lifetimes), undoes what they attached when the stretch it was attached for ends, and
// lists all of it. It knows nothing about Minecraft: when a lifetime comes is told to it from outside
// (bot_lifetimes.js for a bot).
import { createScope } from './scope.js';
import { defineModule } from './module.js';
import { createChain } from './pipeline.js';

/**
 * The moments of an agent's life a module can attach at, besides its own setup (which runs once, when the agent
 * starts). One that repeats undoes, each time it comes, what was attached the time before. A spawn belongs to
 * the scope it happens in: when a new scope comes, the spawn in it is still to come.
 */
export const LIFETIMES = Object.freeze({
    plugins: Object.freeze({ repeats: false, about: "once, when the bot's plugins are loaded and its methods exist" }),
    firstSpawn: Object.freeze({ repeats: false, about: 'once, when the bot first stands in the world' }),
    scope: Object.freeze({ repeats: true, holds: 'spawn', about: 'each time the bot is in another world or dimension than before' }),
    spawn: Object.freeze({ repeats: true, about: 'every spawn, a respawn after a death included' }),
    end: Object.freeze({ repeats: false, about: 'before the process exits, told why ({ reason }); waited for, up to a deadline' }),
});

/** The order of two places (see `placesFrom` in the kernel): number by number, and a place before those under it. */
function byPlace(a, b) {
    for (let i = 0; i < a.length && i < b.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
    return a.length - b.length;
}

// Held here and nowhere else: nothing that can be reached by walking properties from a bot or an agent leads to
// its kernel, so code handed the bot (what the model writes) cannot find it.
const kernels = new WeakMap();

/**
 * The kernel of an agent, or of its bot.
 * @param {object} agentOrBot
 * @returns {object|null}
 */
export function kernelOf(agentOrBot) {
    return (agentOrBot && kernels.get(agentOrBot)) ?? null;
}

/**
 * A slot's answer for an agent or its bot: what a module provided, or the slot's fallback. A bot no kernel
 * knows (a test's, or stock code run by itself) gets the fallback.
 * @template T
 * @param {object} agentOrBot
 * @param {import('./points.js').Slot<T>} slot
 * @returns {T}
 */
export function ask(agentOrBot, slot) {
    const kernel = kernelOf(agentOrBot);
    return kernel ? kernel.ask(slot) : slot.fallback;
}

/**
 * Runs a call through a pipeline, for the code that owns the call: every interceptor the agent's modules
 * attached, then `base`. With no kernel (a test's bot, or stock code run by itself) it is `base` alone.
 * @param {object} agentOrBot
 * @param {import('./points.js').Pipeline} pipeline - one without a `method`
 * @param {Function} base - what is done when every interceptor has passed the call on. The same function at
 *   every call, so that the kernel puts the interceptors over it once
 * @param {...any} args
 */
export function run(agentOrBot, pipeline, base, ...args) {
    const kernel = kernelOf(agentOrBot);
    return kernel ? kernel.run(pipeline, base, ...args) : base(...args);
}

/**
 * A kernel for one agent.
 * @param {object} [options]
 * @param {object} [options.agent] - the agent the modules are for; `ctx.agent`
 * @param {object} [options.config] - the settings; `ctx.config`, and what a module's `enabled` is asked with
 * @param {object} [options.profile] - the agent's profile; `ctx.profile`
 * @param {(error: Error) => void} [options.onFailure] - told when a lifetime handler's promise rejects. Left out,
 *   the error is thrown again, which stops the process: a module that failed is never passed over
 * @param {{log: Function, warn: Function, error: Function}} [options.log]
 */
export function createKernel({ agent = null, config = {}, profile = {}, onFailure = error => { throw error; }, log = console } = {}) {
    const root = createScope({ onError: error => log.error('[framework] Undoing something failed:', error) });
    /** The modules, in the order they were added. */
    const records = [];
    /** Lifetime name -> the handlers attached at it. */
    const handlers = Object.fromEntries(Object.keys(LIFETIMES).map(name => [name, []]));
    /** Lifetime name -> what it was last entered with. A handler attached after that is called at once. */
    const entered = new Map();
    /** While modules are loaded together: the handlers of lifetimes that had come already, to call once all are set up. */
    let caughtUpLater = null;
    /** Slot -> who provides it, and the answer. */
    const provided = new Map();
    /** Slot -> what a host has answering in place of its provider (`standIn`). */
    const standIns = new Map();
    /** Point name -> the point of that name this kernel has met: two points may not share one. */
    const named = new Map();
    /** Pipeline -> its chain: the interceptors and observers attached here. */
    const chains = new Map();
    /** Lifetime name -> the method wrappers to put on when it comes. */
    const wrapsDue = new Map();
    /** Registry -> what was added to it here and by whom, in the order added. */
    const registered = new Map();
    let hostPlaces = 0;
    let ending = null;

    // The modules' order, then the place each thing was attached from. What the host attached comes before any
    // module's.
    const byModule = (a, b) => records.indexOf(a.record) - records.indexOf(b.record) || byPlace(a.place, b.place);
    const inOrder = list => [...list].sort(byModule);
    const failure = (record, doing, error) =>
        Object.assign(new Error(`Module "${record.name}" failed ${doing}: ${error?.message ?? error}`, { cause: error }), { module: record.name });

    /**
     * Counts the places things are attached from in one stretch. A place is a list of numbers: where in its
     * module's setup a thing was attached, or where its lifetime handler was and then where in that handler. A
     * handler called again counts from the start again, so what it attaches is back at the same places, and the
     * order of two things never depends on which was attached last.
     */
    const placesFrom = (path = []) => { let count = 0; return () => [...path, count++]; };
    const hostPlace = () => [hostPlaces++];

    /** Checks a point is of the kind asked for, and the only one of its name here. */
    function known(point, kind) {
        if (point?.kind !== kind) throw new TypeError(`expected a ${kind} (made with define${kind[0].toUpperCase()}${kind.slice(1)}), got ${point?.kind ? `a ${point.kind}` : typeof point}`);
        const first = named.get(point.name);
        if (!first) named.set(point.name, point);
        else if (first !== point) throw new Error(`Two points are called "${point.name}"`);
        return point;
    }

    /** Makes `value` the answer of a slot until `scope` ends. `by` names who provides it. */
    function provide(by, scope, slot, value) {
        known(slot, 'slot');
        if (provided.has(slot)) throw new Error(`"${by}" cannot provide "${slot.name}": "${provided.get(slot).by}" already does`);
        const entry = { by, value: slot.merge ? slot.merge(slot.fallback, value) : value };
        provided.set(slot, entry);
        scope.own(() => { if (provided.get(slot) === entry) provided.delete(slot); });
    }

    /** A slot's answer: what its provider gave, or its fallback; or what a host has standing in for either. */
    function ask(slot) {
        const entry = standIns.get(slot) ?? provided.get(slot);
        return entry ? entry.value : known(slot, 'slot').fallback;
    }

    /** The chain of a pipeline, made when the pipeline is first met. */
    function chainOf(point) {
        known(point, 'pipeline');
        let chain = chains.get(point);
        if (!chain) {
            chain = createChain(point, { compare: byModule, log });
            if (point.method) wrap(point, chain);
            chains.set(point, chain);
        }
        return chain;
    }

    /**
     * Has a pipeline run whenever its method is called: one wrapper, put on at the lifetime the method is there
     * from, over whatever the method is then. An object without the method is left alone.
     */
    function wrap(point, chain) {
        const { of, name, at } = point.method;
        if (at && (!LIFETIMES[at] || LIFETIMES[at].repeats || at === 'end')) throw new Error(`Pipeline "${point.name}": a method is wrapped once, so not at "${at}"`);
        const put = () => {
            const object = agent ? of(agent) : null;
            const original = object?.[name];
            if (typeof original !== 'function') return;
            const runner = chain.over((...args) => original.apply(object, args));
            object[name] = runner;
            root.own(() => { if (object[name] === runner) object[name] = original; });
        };
        if (!at || entered.has(at)) put();
        else wrapsDue.set(at, [...(wrapsDue.get(at) ?? []), put]);
    }

    /** Stands `fn` in a band of a pipeline until `scope` ends. `record` is who attaches it, from `place`. */
    function intercept(record, scope, place, point, band, fn) {
        const chain = chainOf(point);
        const at = point.bands.indexOf(band);
        if (at < 0) throw new Error(`"${record.name}": pipeline "${point.name}" has no band "${band}" (it has: ${point.bands.join(', ')})`);
        if (typeof fn !== 'function') throw new TypeError(`"${record.name}": an interceptor of "${point.name}" is a function (next, ...args)`);
        scope.own(chain.intercept({ record, by: record.name, place, band: at, fn }));
    }

    /** Has `fn` told how each call through a pipeline ended, until `scope` ends. */
    function observe(record, scope, place, point, fn) {
        if (typeof fn !== 'function') throw new TypeError(`"${record.name}": an observer of "${point.name}" is a function`);
        scope.own(chainOf(point).observe({ record, by: record.name, place, fn }));
    }

    /**
     * Adds an entry to a registry until `scope` ends. `record` is who adds it; `open` is whether it may: a
     * module adds entries while it is set up, and at no lifetime.
     */
    function register(record, scope, open, registry, entry, options = {}) {
        known(registry, 'registry');
        if (!open) throw new Error(`"${record.name}" cannot add to "${registry.name}" now: a registry takes a module's entries while the module is set up, and at no lifetime`);
        const undo = registry.put({ agent, by: record.name, kernel }, entry, options);
        if (typeof undo !== 'function') throw new TypeError(`registry "${registry.name}": put answers the function that takes the entry out again`);
        const held = { record, by: record.name, label: registry.label(entry) };
        registered.set(registry, [...(registered.get(registry) ?? []), held]);
        scope.own(() => {
            registered.set(registry, registered.get(registry).filter(other => other !== held));
            undo();
        });
    }

    /** Calls one handler for a lifetime that has come, in a scope of its own. */
    function call(handler, lifetime, args) {
        // A stretch of this handler's still open (the lifetime came again from inside one of its own handlers)
        // is ended first.
        handler.life?.end();
        handler.life = handler.owner.child();
        let result;
        try { result = handler.fn(makeCtx(handler.record, handler.life, { setup: false, path: handler.place }), ...args); }
        catch (error) { throw failure(handler.record, `at "${lifetime}"`, error); }
        if (typeof result?.then === 'function') result.then(null, error => onFailure(failure(handler.record, `at "${lifetime}"`, error)));
    }

    /**
     * What a module is handed: the agent, and the ways to attach to it. Everything attached is held by `scope`.
     * `setup` is whether this is the context of the module's setup, and not of a lifetime; `path` is the place
     * of the lifetime handler it is the context of.
     */
    function makeCtx(record, scope, { setup = true, path = [] } = {}) {
        const place = placesFrom(path);
        return {
            name: record.name,
            agent, profile,
            config: record.config,
            options: record.options,
            get bot() { return agent?.bot ?? null; },
            /** Has the kernel undo `disposable` when this stretch ends: a function, or an object with dispose, stop or close. */
            own: disposable => scope.own(disposable),
            /** Calls `fn` every `ms` milliseconds until this stretch ends. */
            every(ms, fn) {
                const timer = setInterval(fn, ms);
                scope.own(() => clearInterval(timer));
                return timer;
            },
            /** Calls `fn` once, `ms` milliseconds from now, unless this stretch ends first. */
            after(ms, fn) {
                const timer = setTimeout(fn, ms);
                scope.own(() => clearTimeout(timer));
                return timer;
            },
            /** Listens to `event` on an emitter (the bot, say) until this stretch ends. */
            listen(emitter, event, fn) {
                emitter.on(event, fn);
                scope.own(() => emitter.removeListener(event, fn));
            },
            /**
             * Answers a slot for the agent, until this stretch ends. One module at most answers a slot: a second
             * is an error, with both named.
             */
            provide: (slot, value) => provide(record.name, scope, slot, value),
            /** A slot's answer: what a module provided, or the slot's fallback. Ask when the answer is needed, not at setup. */
            ask,
            /**
             * Stands `fn(next, ...args)` in a band of a pipeline, until this stretch ends. `next(...args)` is the
             * rest of the pipeline; throw a `Refusal` to refuse the call.
             */
            intercept: (pipeline, band, fn) => intercept(record, scope, place(), pipeline, band, fn),
            /**
             * Has `fn({ outcome, args, result, error })` told of each call through a pipeline after it ends,
             * until this stretch ends. It cannot change the call: for that, intercept.
             */
            observe: (pipeline, fn) => observe(record, scope, place(), pipeline, fn),
            /**
             * Adds an entry to a registry (the commands, say), taken out again when the module is taken
             * off the agent. Only while the module is set up: these lists are settled before the bot is in the
             * world.
             */
            register: (registry, entry, options) => register(record, scope, setup && record.settingUp, registry, entry, options),
            /** Takes this module off the agent: everything it attached is undone. For a handle that offers a `stop`. */
            stop: () => kernel.remove(record.name),
            /**
             * Calls `fn(ctx, ...args)` when a lifetime comes, with a `ctx` of that stretch: what it attaches is
             * undone when the lifetime comes again, or when the stretch `at` was called in ends. A lifetime that
             * has already come is handled at once.
             */
            at(lifetime, fn) {
                if (!LIFETIMES[lifetime]) throw new Error(`Module "${record.name}": no lifetime is called "${lifetime}" (there are: ${Object.keys(LIFETIMES).join(', ')})`);
                if (typeof fn !== 'function') throw new TypeError(`Module "${record.name}": at("${lifetime}") needs a function`);
                const handler = { record, place: place(), fn, owner: scope, life: null };
                handlers[lifetime].push(handler);
                scope.own(() => { handlers[lifetime] = handlers[lifetime].filter(held => held !== handler); });
                if (lifetime === 'end' || !entered.has(lifetime)) return;
                if (caughtUpLater) caughtUpLater.push({ handler, lifetime });
                else call(handler, lifetime, entered.get(lifetime));
            },
        };
    }

    /** Sets one module up (`add`) at a place in the order, after the others when none is given. */
    function put(manifest, { config: ownConfig = config, ...options } = {}, at = records.length) {
        manifest = defineModule(manifest);
        if (ending) throw new Error(`Module "${manifest.name}" cannot be added to an agent that is ending`);
        if (records.some(record => record.name === manifest.name)) throw new Error(`Two modules are called "${manifest.name}"`);
        const record = { name: manifest.name, manifest, config: ownConfig, options, on: false, handle: null, scope: null };
        records.splice(at, 0, record);
        try { record.on = kernel.enables(manifest, { config: ownConfig }); }
        catch (error) {
            records.splice(records.indexOf(record), 1);
            throw failure(record, 'to say whether it is on', error);
        }
        if (!record.on) return kernel.module(record.name);
        record.scope = root.child();
        record.settingUp = true;
        try {
            record.handle = manifest.setup(makeCtx(record, record.scope));
            if (typeof record.handle?.then === 'function') throw new Error('setup(ctx) returned a promise; set up at once, and do what must wait at a lifetime');
        } catch (error) {
            record.scope.end();
            record.on = false;
            records.splice(records.indexOf(record), 1);
            throw failure(record, 'to set up', error);
        } finally { record.settingUp = false; }
        return kernel.module(record.name);
    }

    /**
     * Sets several modules up together: all of them or none. `setUp(added)` sets each one up and calls `added` with its
     * name.
     */
    function together(setUp) {
        // On a bot whose lifetimes have come already, every module is set up before any is told of them, as
        // at a real start: the handlers for what has come are called after the last setup, lifetime by
        // lifetime, in the modules' order.
        const waiting = caughtUpLater = [];
        const added = [];
        try {
            setUp(name => added.push(name));
            // What a handler attaches for a lifetime that has come waits its turn too: a spawn handler
            // attached at "scope" is called with the other spawn handlers, after every scope handler.
            const next = lifetime => inOrder(waiting.filter(due => due.lifetime === lifetime).map(due => due.handler))[0];
            for (let told = true; told;) {
                told = false;
                for (const lifetime of Object.keys(LIFETIMES)) {
                    for (let handler = next(lifetime); handler; handler = next(lifetime)) {
                        waiting.splice(waiting.findIndex(due => due.handler === handler), 1);
                        if (handlers[lifetime].includes(handler) && entered.has(lifetime)) call(handler, lifetime, entered.get(lifetime));
                        told = true;
                    }
                }
            }
        } catch (error) {
            // All of them or none: the ones set up before the failure have not been told of every lifetime
            // that has come, and would be on with half of what they attach.
            caughtUpLater = null;
            for (const name of added.reverse()) kernel.remove(name);
            throw error;
        } finally { caughtUpLater = null; }
    }

    const kernel = {
        /**
         * Adds one module and, when it is enabled for this agent, sets it up. A setup that throws stops here, with
         * the module's name in the error, whatever it had attached undone, and the module forgotten, so it can
         * be added again.
         * @param {import('./module.js').Manifest} manifest
         * @param {object} [options] - handed to the module as `ctx.options` (a test's folders, say). Its `config`,
         *   when it has one, is this module's settings in place of the agent's
         * @returns {{name: string, on: boolean, handle: any}}
         */
        add: (manifest, options) => put(manifest, options),

        /**
         * Whether a module would run for this agent: what its `enabled` says of the settings and the profile.
         * @param {import('./module.js').Manifest} manifest
         * @param {object} [options]
         * @param {object} [options.config] - settings to ask with, in place of the agent's
         * @returns {boolean}
         */
        enables(manifest, { config: ownConfig = config } = {}) {
            return manifest.enabled ? !!manifest.enabled(ownConfig, profile) : true;
        },

        /**
         * Takes one module off the agent: everything it attached is undone, and the kernel forgets it, so it can
         * be added again. A module the kernel does not have is left alone.
         * @param {string} name
         * @returns {boolean} whether there was such a module
         */
        remove(name) {
            const at = records.findIndex(record => record.name === name);
            if (at < 0) return false;
            const [record] = records.splice(at, 1);
            record.on = false;
            record.scope?.end();
            return true;
        },

        /**
         * Adds the modules in the order given, which is the order everything of theirs runs in. All of them or
         * none: when one fails, to set up or at a lifetime that has come already, the ones added with it are
         * taken off again, and the failure is thrown.
         * @param {import('./module.js').Manifest[]} manifests
         * @param {object} [options]
         * @param {Object<string, object>} [options.options] - `ctx.options` for the modules named
         */
        load(manifests, { options = {} } = {}) {
            together(added => { for (const manifest of manifests) added(kernel.add(manifest, options[manifest?.name]).name); });
            return kernel;
        },

        /**
         * The modules a change of settings reaches, in order: those that name one of them (`settings`), those the
         * settings as they are now turn on or off, and those that follow one of these (`follows`).
         * @param {string[]} keys - the settings that changed, and the profile's keys that did
         * @returns {string[]} their names
         */
        affectedBy(keys) {
            // Every module is asked whether it is on, so that settings it can't go by are thrown here, before any is undone.
            const reached = new Set(records.filter(({ manifest, config: ownConfig, on }) => kernel.enables(manifest, { config: ownConfig }) !== on
                || manifest.settings?.some(key => keys.includes(key))).map(record => record.name));
            for (let before = -1; before !== reached.size;) {
                before = reached.size;
                for (const { name, manifest } of records) if (manifest.follows?.some(other => reached.has(other))) reached.add(name);
            }
            return records.map(record => record.name).filter(name => reached.has(name));
        },

        /** Whether none of these modules has a part in what the bot does, so that they can be set up afresh at any moment. */
        onlyWatch: names => names.every(name => records.find(record => record.name === name)?.manifest.onlyWatches),

        /**
         * Sets modules up afresh under the settings as they are now, each in its own place in the order: everything
         * they attached is undone, and those that are enabled are set up together, as `load` does. A module that was
         * off can come on this way, and one that was on go off. When one fails, none of them is on, the failure is
         * thrown, and the same call can be made again.
         * @param {string[]} names - modules the kernel has (`affectedBy`)
         */
        renew(names) {
            const places = records.flatMap((record, at) => (names.includes(record.name) ? [{ record, at }] : []));
            for (const { record } of [...places].reverse()) kernel.remove(record.name);
            try {
                together(added => {
                    for (const { record, at } of places) added(put(record.manifest, { config: record.config, ...record.options }, at).name);
                });
            } catch (error) {
                for (const { record, at } of places) records.splice(at, 0, Object.assign(record, { on: false, handle: null, scope: null }));
                throw error;
            }
        },

        /**
         * Answers a slot from outside any module (a host, or a test standing in for a module).
         * @param {object} slot
         * @param {any} value
         * @param {string} [by] - who provides it, for the listing and for errors
         * @returns {() => void} takes the answer back
         */
        provide(slot, value, by = 'host') {
            const scope = root.child();
            provide(by, scope, slot, value);
            return () => scope.end();
        },

        /** A slot's answer: what was provided, or the slot's fallback. */
        ask,

        /**
         * Has a slot answer `value` in place of whoever provides it, now or later, from outside any module: a test
         * or a live scene that stands in for a module, or leaves one module's answer out (with the slot's fallback
         * as the value).
         * @param {object} slot
         * @param {any} value
         * @returns {() => void} takes the stand-in away, and the provider's answer is back
         */
        standIn(slot, value) {
            known(slot, 'slot');
            const entry = { value: slot.merge ? slot.merge(slot.fallback, value) : value };
            standIns.set(slot, entry);
            return () => { if (standIns.get(slot) === entry) standIns.delete(slot); };
        },

        /**
         * Intercepts a pipeline from outside any module (a host, or a test standing in for a module): before
         * every module's interceptor of the same band.
         * @param {object} pipeline
         * @param {string} band
         * @param {(next: Function, ...args: any[]) => any} fn
         * @param {string} [by] - who attaches it, for the listing and for errors
         * @returns {() => void} takes it off again
         */
        intercept(pipeline, band, fn, by = 'host') {
            const scope = root.child();
            intercept({ name: by }, scope, hostPlace(), pipeline, band, fn);
            return () => scope.end();
        },

        /**
         * Adds an entry to a registry from outside any module (a host, or a test standing in for a module), at
         * any time.
         * @param {object} registry
         * @param {any} entry
         * @param {object} [options] - the registry's own
         * @param {string} [by] - who adds it, for the listing and for the registry's rules
         * @returns {() => void} takes the entry out again
         */
        register(registry, entry, options, by = 'host') {
            const scope = root.child();
            register({ name: by }, scope, true, registry, entry, options);
            return () => scope.end();
        },

        /** Observes a pipeline from outside any module. Returns what stops it. */
        observe(pipeline, fn, by = 'host') {
            const scope = root.child();
            observe({ name: by }, scope, hostPlace(), pipeline, fn);
            return () => scope.end();
        },

        /** Runs one call through a pipeline over `base`: see the exported `run`. */
        run(pipeline, base, ...args) {
            if (pipeline?.method) throw new Error(`Pipeline "${pipeline.name}" runs as a method (${pipeline.method.name}): call the method`);
            return chainOf(pipeline).run(base, args);
        },

        /** Has the kernel undo `disposable` when it is disposed of: for what a host attaches for it (what tells it the bot's lifetimes). */
        own: disposable => root.own(disposable),

        /** Makes `kernelOf(target)` answer this kernel: called with the bot once the agent has one. */
        bind(target) {
            kernels.set(target, kernel);
            root.own(() => { if (kernels.get(target) === kernel) kernels.delete(target); });
            return kernel;
        },

        /**
         * Says a lifetime has come: its handlers are called in the modules' order. One that comes once is only
         * taken the first time; one that repeats first undoes what was attached the time before.
         * @param {string} lifetime - any but "end", which has `end()`
         * @returns {boolean} whether the handlers were called
         */
        enter(lifetime, ...args) {
            if (!LIFETIMES[lifetime] || lifetime === 'end') throw new Error(`"${lifetime}" is not a lifetime that can be entered`);
            if (ending || root.ended) return false;
            if (entered.has(lifetime) && !LIFETIMES[lifetime].repeats) return false;
            entered.set(lifetime, args);
            // The methods that are there from now on are wrapped before any module is told.
            for (const put of wrapsDue.get(lifetime) ?? []) put();
            wrapsDue.delete(lifetime);
            const endLives = held => { for (let i = held.length - 1; i >= 0; i--) { held[i].life?.end(); held[i].life = null; } };
            // A lifetime that holds another (a scope holds its spawns) ends that one's stretch first, the newest
            // things first; and a handler attached in the new stretch for the one it holds waits for it to come.
            const { holds } = LIFETIMES[lifetime];
            if (holds) {
                entered.delete(holds);
                endLives(inOrder(handlers[holds]));
            }
            const due = inOrder(handlers[lifetime]);
            endLives(due);
            for (const handler of due) {
                // One removed by an earlier handler of this round is not called.
                if (handlers[lifetime].includes(handler)) call(handler, lifetime, args);
            }
            return true;
        },

        /** Whether a lifetime has come. */
        entered: lifetime => entered.has(lifetime),

        /**
         * The end: every module's "end" handler is called, in order and at once, with why the agent is ending
         * (`{ reason }`), and the promises they return are waited for, up to a deadline. Call it before the process
         * exits. A handler that fails is reported and does not stop the others. A second call returns the first
         * one's promise, and the first call's reason is the one told.
         * @param {object} [options]
         * @param {number} [options.deadlineMs]
         * @param {string|null} [options.reason] - in words: the shutdown message, say. Null when none was given
         * @returns {Promise<{late: string[]}>} the modules that had not finished at the deadline
         */
        end({ deadlineMs = 3000, reason = null } = {}) {
            if (ending) return ending;
            // Set before any handler runs: one that reaches the end again (through the agent's exit) gets this
            // same promise, and nothing is added or entered from here on.
            let finish;
            ending = new Promise(resolve => { finish = resolve; });
            const pending = new Map();
            for (const handler of inOrder(handlers.end)) {
                const { record } = handler;
                try {
                    const result = handler.fn(makeCtx(record, handler.owner, { setup: false, path: handler.place }), { reason });
                    if (typeof result?.then !== 'function') continue;
                    const waited = Promise.resolve(result).then(null, error => log.error(`[framework] ${failure(record, 'at "end"', error).message}`))
                        .then(() => pending.delete(waited));
                    pending.set(waited, record.name);
                } catch (error) {
                    log.error(`[framework] ${failure(record, 'at "end"', error).message}`);
                }
            }
            finish((async () => {
                let timer = null;
                const deadline = new Promise(resolve => { timer = setTimeout(resolve, deadlineMs); });
                await Promise.race([Promise.all(pending.keys()), deadline]);
                clearTimeout(timer);
                const late = [...new Set(pending.values())];
                if (late.length) log.warn(`[framework] Not finished ${deadlineMs} ms after the end was called: ${late.join(', ')}`);
                return { late };
            })());
            return ending;
        },

        /** Undoes everything every module attached, the last module's first. For a host that outlives its agent (a test). */
        dispose() {
            root.end();
        },

        /** One module as the kernel knows it, or null. */
        module(name) {
            const record = records.find(held => held.name === name);
            return record ? { name: record.name, on: record.on, handle: record.handle } : null;
        },

        /** The modules, in order. */
        get modules() { return records.map(record => kernel.module(record.name)); },

        /**
         * Everything the kernel holds, as text that reads the same for the same setup: the modules in order with
         * whether each is on, each lifetime with the modules attached at it, each slot that has a provider, each
         * pipeline something is attached to, then each registry something was added to.
         */
        describe() {
            const width = Math.max(0, ...records.map(record => record.name.length), ...Object.keys(LIFETIMES).map(name => name.length));
            const lines = ['# Modules, in order'];
            for (const record of records) lines.push(`${record.name.padEnd(width)}  ${record.on ? 'on' : 'off'}`);
            lines.push('', '# Lifetimes');
            for (const lifetime of Object.keys(LIFETIMES)) {
                const names = [...new Set(inOrder(handlers[lifetime]).map(handler => handler.record.name))];
                lines.push(`${lifetime.padEnd(width)}  ${names.join(', ') || '-'}`);
            }
            lines.push('', '# Slots, by name, with who provides each');
            const answered = [...provided].map(([slot, entry]) => [slot.name, entry.by]).sort(([a], [b]) => a.localeCompare(b));
            const slotWidth = Math.max(0, ...answered.map(([name]) => name.length));
            const stoodInFor = new Set([...standIns.keys()].map(slot => slot.name));
            for (const [name, by] of answered) lines.push(`${name.padEnd(slotWidth)}  ${by}${stoodInFor.has(name) ? ' (a host stands in)' : ''}`);
            if (!answered.length) lines.push('-');
            lines.push('', '# Pipelines, by name: who intercepts each, outermost first, then who observes it');
            const run = [...chains].map(([point, chain]) => {
                const bands = point.bands.map(band => [band, chain.interceptors.filter(held => held.band === band).map(held => held.by)])
                    .filter(([, names]) => names.length).map(([band, names]) => `${band}: ${names.join(', ')}`);
                const watched = chain.observers.length ? [`observed by: ${chain.observers.join(', ')}`] : [];
                return [point.name, [...bands, ...watched].join('; ')];
            }).filter(([, text]) => text).sort(([a], [b]) => a.localeCompare(b));
            const runWidth = Math.max(0, ...run.map(([name]) => name.length));
            for (const [name, text] of run) lines.push(`${name.padEnd(runWidth)}  ${text}`);
            if (!run.length) lines.push('-');
            const lists = [...registered].filter(([, held]) => held.length).sort(([a], [b]) => a.name.localeCompare(b.name));
            if (lists.length) {
                lines.push('', '# Registries, by name: what each module added, in the order added');
                const listWidth = Math.max(0, ...lists.map(([registry]) => registry.name.length));
                for (const [registry, held] of lists) {
                    const by = new Map();
                    // In the modules' order, as everywhere: one set up afresh adds its entries after the others'.
                    const listed = [...held].sort((a, b) => records.indexOf(a.record) - records.indexOf(b.record));
                    for (const { by: who, label } of listed) by.set(who, [...(by.get(who) ?? []), label]);
                    lines.push(`${registry.name.padEnd(listWidth)}  ${[...by].map(([who, labels]) => `${who}: ${labels.join(', ')}`).join('; ')}`);
                }
            }
            return lines.join('\n') + '\n';
        },
    };
    if (agent && typeof agent === 'object') kernel.bind(agent);
    return kernel;
}
