// What a part of the agent tells of what happened in it, for whoever listens (a module, through `ctx.listen`).
//
// A fact is told where it happens, at once, so a listener's record of it lands in its place among the rest. It
// changes nothing: the code that tells it goes on as it would with no one listening. A listener that fails is
// reported, and the code that told the fact never sees its error.
import { EventEmitter } from 'node:events';

export class Facts extends EventEmitter {
    /**
     * Tells every listener of `name` that it happened.
     * @param {string} name
     * @param {object} [fact] - what happened
     */
    tell(name, fact = {}) {
        for (const listener of this.listeners(name)) {
            try { listener(fact); }
            catch (error) { console.warn(`[facts] a listener to "${name}" failed:`, error?.stack || error); }
        }
    }
}
