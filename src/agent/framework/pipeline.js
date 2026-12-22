// One pipeline's interceptors for one agent, and the functions that run a call through them.
//
// The interceptors are put together into one function when they change, not at each call: a call through a
// pipeline nobody intercepts costs a function call more than the call itself.
import { Refusal } from './points.js';

/**
 * An interceptor as the chain holds it.
 * @typedef {object} Entry
 * @property {number} band - the index of its band in the pipeline's list
 * @property {(next: Function, ...args: any[]) => any} fn
 * @property {string} by - who attached it, for the listing and for errors
 */

/** `fn` as a function that always answers with a promise: what it throws before it waits arrives as a rejection. */
const promised = fn => (...args) => new Promise(resolve => { resolve(fn(...args)); });

/**
 * The chain of one pipeline.
 * @param {import('./points.js').Pipeline} point
 * @param {object} [options]
 * @param {(a: Entry, b: Entry) => number} [options.compare] - the order of two entries of one band
 * @param {{error: Function}} [options.log]
 */
export function createChain(point, { compare = () => 0, log = console } = {}) {
    let entries = [];
    let observers = [];
    // Counts the changes, so a runner knows when what it put together is out of date.
    let stamp = 0;
    const runners = new WeakMap();

    const sorted = list => [...list].sort((a, b) => (a.band ?? 0) - (b.band ?? 0) || compare(a, b));
    /**
     * One interceptor over the rest of the pipeline. Where the pipeline's owner gives refusals a shape, a refusal
     * takes it here: everything outside the interceptor that refused sees what the caller will.
     */
    function link(entry, next) {
        // In an async pipeline every step answers with a promise, whatever the interceptor is: one that throws
        // before it waits for anything arrives as a rejection to the one outside it, as to the caller.
        const call = point.sync ? (...args) => entry.fn(next, ...args) : promised((...args) => entry.fn(next, ...args));
        if (!point.refused) return call;
        const shaped = (error, args) => {
            if (error instanceof Refusal) return point.refused(error, ...args);
            throw error;
        };
        return point.sync
            ? (...args) => { try { return call(...args); } catch (error) { return shaped(error, args); } }
            : async (...args) => { try { return await call(...args); } catch (error) { return shaped(error, args); } };
    }
    /** The interceptors over `base` as one function, the outermost called first. */
    const compose = base => sorted(entries).reduceRight((next, entry) => link(entry, next), point.sync ? base : promised(base));

    /**
     * Tells the observers how a call ended. One that throws is reported, and the others are still told; so is one
     * whose promise rejects, which nobody waits for.
     */
    function tell(outcome, args, result, error) {
        for (const observer of observers) {
            const report = failure => log.error(`[framework] "${observer.by}" failed watching "${point.name}":`, failure);
            try {
                const told = observer.fn({ outcome, args, result, error });
                if (typeof told?.then === 'function') told.then(null, report);
            } catch (failure) { report(failure); }
        }
    }

    /** A call that threw: the observers are told, and it is thrown on to the caller. */
    function failed(error, args) {
        if (observers.length) tell(error instanceof Refusal ? 'refused' : 'threw', args, undefined, error);
        throw error;
    }

    function attach(list, entry) {
        list.push(entry);
        stamp++;
        return () => {
            const at = list.indexOf(entry);
            if (at < 0) return;
            list.splice(at, 1);
            stamp++;
        };
    }

    return {
        /** Adds an interceptor. Returns what takes it off again. */
        intercept: entry => attach(entries, entry),

        /**
         * Adds an observer, told of each call after it ends: `{ outcome, args, result, error }`. The outcome is
         * 'done', 'threw', or 'refused' for a refusal that was thrown to the caller. Where refusals have a shape,
         * a refused call is 'done' with that shape as its result, as its caller sees it.
         */
        observe: observer => {
            const detach = attach(observers, observer);
            observers = sorted(observers);
            return () => { detach(); observers = observers.filter(held => held !== observer); };
        },

        /**
         * A function that runs calls through the pipeline, down to `base`. It follows the interceptors as they
         * come and go.
         * @param {Function} base - what is done when every interceptor has passed the call on
         * @returns {Function}
         */
        over(base) {
            let built = base;
            let builtAt = -1;
            const current = () => {
                if (builtAt !== stamp) {
                    // With nobody standing in it, a call is the call itself.
                    built = entries.length ? compose(base) : base;
                    builtAt = stamp;
                }
                return built;
            };
            if (point.sync) {
                return function (...args) {
                    let result;
                    try { result = current()(...args); } catch (error) { return failed(error, args); }
                    if (observers.length) tell('done', args, result);
                    return result;
                };
            }
            return async function (...args) {
                let result;
                try { result = await current()(...args); } catch (error) { return failed(error, args); }
                if (observers.length) tell('done', args, result);
                return result;
            };
        },

        /** Runs one call through the pipeline over `base`: for the code that owns the call. */
        run(base, args) {
            let runner = runners.get(base);
            if (!runner) runners.set(base, runner = this.over(base));
            return runner(...args);
        },

        /** The interceptors, outermost first, as `{ band, by }`. */
        get interceptors() { return sorted(entries).map(entry => ({ band: point.bands[entry.band], by: entry.by })); },
        /** Who observes it, in order. */
        get observers() { return observers.map(observer => observer.by); },
    };
}
