// A scope: the list of things to undo when a stretch of an agent's life ends.
//
// Whatever a module attaches is held by a scope, and ending the scope removes it all, newest first. Scopes nest:
// a scope's children end with it, so what a module attached for one spawn goes when the next spawn comes, and
// everything a module attached goes when the module does. No module writes its own teardown.

/**
 * Something a scope can undo: a function to call, or an object with a `dispose`, `stop` or `close` method.
 * @typedef {(() => void) | {dispose: () => void} | {stop: () => void} | {close: () => void}} Disposable
 */

const METHODS = ['dispose', 'stop', 'close'];
const canUndo = disposable => typeof disposable === 'function' || METHODS.some(method => typeof disposable?.[method] === 'function');

/** Undoes one disposable. */
function undo(disposable) {
    if (typeof disposable === 'function') return disposable();
    return disposable[METHODS.find(method => typeof disposable[method] === 'function')]();
}

/**
 * A new scope.
 * @param {object} [options]
 * @param {(error: Error) => void} [options.onError] - told of a disposable that threw while it was undone; the
 *   rest are still undone
 * @param {() => void} [options.onEnd] - called once, when the scope ends
 * @returns {{own: Function, child: Function, end: Function, ended: boolean}}
 */
export function createScope({ onError = error => console.error('[framework] Undoing something failed:', error), onEnd = null } = {}) {
    let owned = [];
    let ended = false;
    const scope = {
        get ended() { return ended; },
        /**
         * Has the scope undo `disposable` when it ends. Owned by a scope that has already ended, it is undone at
         * once: nothing outlives the stretch it was attached for.
         * @template T
         * @param {T & Disposable} disposable
         * @returns {T}
         */
        own(disposable) {
            if (!canUndo(disposable)) throw new TypeError('a scope can only own a function, or an object with a dispose, stop or close method');
            if (ended) undo(disposable);
            else owned.push(disposable);
            return disposable;
        },
        /** A scope that ends with this one, or sooner by itself. */
        child() {
            const endInner = () => inner.end();
            // One that ended by itself is forgotten, so a scope made anew at every spawn doesn't pile up here.
            const inner = createScope({ onError, onEnd: () => { owned = owned.filter(held => held !== endInner); } });
            scope.own(endInner);
            return inner;
        },
        /** Undoes everything the scope owns, newest first. Ending twice does nothing more. */
        end() {
            if (ended) return;
            ended = true;
            const all = owned;
            owned = [];
            for (let i = all.length - 1; i >= 0; i--) {
                try { undo(all[i]); } catch (error) { onError(error); }
            }
            onEnd?.();
        },
    };
    return scope;
}
