import { AsyncLocalStorage } from 'node:async_hooks';

const context = new AsyncLocalStorage();
export function actionContext(bot) {
    const owner = context.getStore();
    return owner?.bot === bot ? owner : null;
}
export function assertActionOwner(bot) {
    const owner = actionContext(bot);
    if (owner?.signal.aborted) throw owner.signal.reason || new Error('Action cancelled');
}
export const withAction = (owner, fn) => context.run(owner, fn);
export const withoutAction = fn => context.exit(fn);
export function onActionCleanup(bot, fn) {
    const callbacks = actionContext(bot)?.cleanups;
    callbacks?.add(fn);
    return () => callbacks?.delete(fn);
}
/**
 * Keeps the pathfinder's movements as they are now, for a skill about to walk with movements of its own. Whatever
 * walks next without setting any walks with those that are set, so the limits of one walk must end with it.
 * @returns {() => void} puts them back; to be called once the walk is over, whichever way it ended. An action that
 * is stopped puts them back as it is released, before the next one starts, and a call after that does nothing.
 */
export function keepMovements(bot) {
    const kept = bot.pathfinder.movements;
    let done = false;
    const putBack = () => {
        if (done) return;
        done = true;
        unregister();
        // outside the action: once it is stopped, what it asks of the bot is dropped (guardBotActions)
        if (kept) withoutAction(() => bot.pathfinder.setMovements(kept));
    };
    const unregister = onActionCleanup(bot, putBack);
    return putBack;
}
export function releaseAction(owner) {
    // the last one first, so that what was changed twice ends as it was before the first change
    for (const cleanup of [...(owner.cleanups || [])].reverse()) {
        try { withoutAction(cleanup); } catch (error) { console.warn('Action cleanup:', error.message); }
    }
    owner.cleanups?.clear();
}

// A cancelled action may finish an awaited operation later. It must never start
// another operation after a newer action has taken ownership of the bot.
// An action past its deadline reads as interrupted too, so code that never waits, and
// so never lets the action's timer fire, still sees that its time is up.
export function guardBotActions(bot) {
    let interrupt = Boolean(bot.interrupt_code);
    Object.defineProperty(bot, 'interrupt_code', {configurable:true,
        get() {
            const owner = actionContext(bot);
            return interrupt || Boolean(owner?.signal.aborted) || Date.now() >= (owner?.deadline ?? Infinity);
        },
        set(value) { if (!actionContext(bot)?.signal.aborted) interrupt = Boolean(value); },
    });
    // What the action says is the bot's output. What a stopped one says late, or puts back, is no part of it.
    let output = bot.output;
    Object.defineProperty(bot, 'output', {configurable:true, enumerable:true,
        get: () => output,
        set(value) { if (!actionContext(bot)?.signal.aborted) output = value; },
    });
    for (const name of ['dig', 'equip', 'placeBlock', '_placeBlockWithOptions', 'activateBlock', 'look', 'lookAt', 'toss', 'tossStack',
        'craft','openFurnace','openChest','openContainer','clickWindow','closeWindow','transfer','consume','fish','sleep']) {
        const original = bot[name];
        if (typeof original !== 'function') continue;
        bot[name] = async function (...args) {
            assertActionOwner(bot);
            if (name === 'dig') bot.emit('action_dig_target', args[0]);
            return await original.apply(this, args);
        };
    }
    for (const [object, name] of [[bot, 'setControlState'], [bot.pathfinder, 'setGoal'], [bot.pathfinder, 'setMovements'],
        ...['chat','attack','activateItem','activateEntity','setQuickBarSlot'].map(name => [bot,name])]) {
        const original = object?.[name];
        if (!original) continue;
        object[name] = function (...args) {
            if (actionContext(bot)?.signal.aborted) return;
            return original.apply(this, args);
        };
    }
    const goto = bot.pathfinder?.goto;
    if (goto) bot.pathfinder.goto = async function (...args) {
        assertActionOwner(bot);
        return await goto.apply(this, args);
    };
}

export async function cancellable(bot, operation, timeoutMs, cleanup = () => {}) {
    assertActionOwner(bot);
    const signal = actionContext(bot)?.signal;
    let timer, abort;
    try {
        return await Promise.race([
            Promise.resolve().then(operation),
            new Promise((_, reject) => {
                abort = () => { withoutAction(cleanup); reject(signal.reason || new Error('Action cancelled')); };
                signal?.addEventListener('abort', abort, {once: true});
                if (signal?.aborted) abort();
                if (timeoutMs > 0) timer = setTimeout(() => {
                    cleanup();
                    reject(Object.assign(new Error(`Operation made no progress within ${timeoutMs} ms`), {code: 'timeout'}));
                }, timeoutMs);
            }),
        ]);
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
    }
}
