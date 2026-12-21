// The boundary between generated code and the rest of the process. Everything generated code is given goes
// through it: the bot, the skills, and the packages it can use.
//
// The SES compartment (lockdown.js) keeps generated code away from process, fs and the network. That is not
// enough on its own, because the objects it is handed are the host's own. Given a real host object, generated code
// can put a function of its own where the host will call it, on the object or on a prototype it shares with
// everything else of its class, and the host then calls that function with the real bot, or a socket, as `this`.
//
// So nothing crosses bare, in either direction:
//   - a host object reaches generated code as a proxy. What is read through it is wrapped the same way, so there
//     is no path from it to a bare host object.
//   - an object or function of generated code reaches the host as a proxy too. When the host calls such a
//     function, `this` and the arguments it gets are wrapped first. So a function planted on a host object gets
//     the wrapped bot, never the real one.
//   - going back the way it came, a proxy is taken off again: the host always works with its own real objects.
//
// On top of that:
//   - `blocked` names properties of one object, the bot, that can not be read or written at all, including when
//     reached through the prototype and called with the bot as `this`.
//   - host constructors and their prototypes are shared and read-only.
//   - objects marked readOnly, and what is read from them, can not be changed. That is a guard against a model
//     "fixing" shared game data, not a security boundary: copies handed out by host functions are not covered.
//   - writes that would run a setter, or that would change __proto__ or a function's prototype, are refused.
//
// What passes bare: primitives, and the compartment's own frozen built-ins (Object, Array, and their methods,
// prototypes and the like, hardened by lockdown). They have to stay bare: if one were proxied, calling it would
// unwrap the bot before the built-in ran, so the proxy traps would not see it. Host-only entry points such as
// Function and eval are refused. Everything else is proxied in both
// directions, including mutable built-ins such as Date, RegExp, Map, Set, typed arrays, errors and promises: an
// object of generated code must never be used by the host without the membrane in between.

const isObject = (value) => (typeof value === 'object' && value !== null) || typeof value === 'function';
// Modules loaded before lockdown may retain the original constructor.
const initialError = Error;

// Standard globals whose objects are safe to share with generated code when lockdown has frozen them. Function
// and eval are left out on purpose: this realm's Function creates host-realm functions, which would escape.
const INTRINSIC_NAMES = [
    'Object', 'Array', 'Number', 'String', 'Boolean', 'Symbol', 'BigInt', 'Math', 'JSON', 'Reflect', 'Proxy',
    'Intl', 'Atomics', 'Iterator', 'AsyncIterator', 'WeakRef', 'FinalizationRegistry', 'Temporal',
    'Date', 'RegExp', 'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet',
    'ArrayBuffer', 'SharedArrayBuffer', 'DataView', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array',
    'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array',
    'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError', 'AggregateError',
    'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURI', 'encodeURIComponent', 'decodeURI',
    'decodeURIComponent', 'escape', 'unescape',
];

// Prototypes of built-in iterators are not properties of a global, so collect a sample of each kind too.
const INTRINSIC_SAMPLES = [
    () => [][Symbol.iterator](),
    () => new Map().entries(),
    () => new Set().values(),
    () => ''[Symbol.iterator](),
    () => /a/[Symbol.matchAll]('a'),
    () => (function* () {})(),
    () => (async function* () {})(),
];

let intrinsics = null;
let slotIntrinsics = null;

function addPrototypeFunctions(found, proto) {
    if (!isObject(proto)) return;
    for (const key of Reflect.ownKeys(proto)) {
        if (key === 'constructor') continue; // constructors can stay bare
        let descriptor;
        try { descriptor = Reflect.getOwnPropertyDescriptor(proto, key); } catch (err) { continue; }
        if (!descriptor) continue;
        for (const field of ['value', 'get', 'set'])
            if (typeof descriptor[field] === 'function') found.add(descriptor[field]);
        // Tamed engines may expose a method through an accessor; include what it returns too.
        try {
            const value = Reflect.get(proto, key);
            if (typeof value === 'function') found.add(value);
        } catch (err) { /* a getter such as Map.prototype.size needs an instance */ }
    }
}

function collectIntrinsics() {
    const found = new WeakSet();
    const slots = new WeakSet();
    // SES keeps the initial realm's Error separate from the shared constructor.
    const stack = [Error.prototype.constructor];
    for (const name of INTRINSIC_NAMES) {
        const descriptor = Reflect.getOwnPropertyDescriptor(globalThis, name);
        if (descriptor && 'value' in descriptor) stack.push(descriptor.value);
    }
    for (const makeSample of INTRINSIC_SAMPLES) {
        try { stack.push(Reflect.getPrototypeOf(makeSample())); } catch (err) { /* not in this engine */ }
    }
    while (stack.length > 0) {
        const value = stack.pop();
        if (!isObject(value) || found.has(value)) continue;
        found.add(value);
        try {
            const proto = Reflect.getPrototypeOf(value);
            if (proto) stack.push(proto);
        } catch (err) { /* ignore exotic objects */ }
        let keys;
        try { keys = Reflect.ownKeys(value); } catch (err) { continue; }
        for (const key of keys) {
            let descriptor;
            try { descriptor = Reflect.getOwnPropertyDescriptor(value, key); } catch (err) { continue; }
            if (!descriptor) continue;
            if ('value' in descriptor) stack.push(descriptor.value);
            if (descriptor.get) stack.push(descriptor.get);
            if (descriptor.set) stack.push(descriptor.set);
        }
    }

    // Methods needing a real receiver with an internal slot (Map, Date, Promise, typed arrays...) can not run on
    // a proxy: keep proxying them so the call unwraps the receiver, like any other host method.
    const slotPrototypes = ['Date', 'RegExp', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Promise', 'ArrayBuffer',
        'SharedArrayBuffer', 'DataView', 'String', 'Number', 'Boolean', 'Symbol', 'BigInt',
        'WeakRef', 'FinalizationRegistry', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array',
        'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array'];
    for (const name of slotPrototypes) {
        const ctor = globalThis[name];
        if (typeof ctor === 'function' && ctor.prototype) addPrototypeFunctions(slots, ctor.prototype);
    }
    if (typeof globalThis.Uint8Array === 'function')
        addPrototypeFunctions(slots, Object.getPrototypeOf(globalThis.Uint8Array.prototype));
    for (const namespace of ['Intl', 'Temporal']) {
        const object = globalThis[namespace];
        if (!isObject(object)) continue;
        for (const key of Reflect.ownKeys(object)) {
            let descriptor;
            try { descriptor = Reflect.getOwnPropertyDescriptor(object, key); } catch (err) { continue; }
            const ctor = descriptor?.value;
            if (typeof ctor === 'function' && ctor.prototype) addPrototypeFunctions(slots, ctor.prototype);
        }
    }
    for (const makeSample of INTRINSIC_SAMPLES) {
        try {
            let proto = Reflect.getPrototypeOf(makeSample());
            while (isObject(proto) && proto !== Object.prototype && proto !== Function.prototype) {
                addPrototypeFunctions(slots, proto);
                proto = Reflect.getPrototypeOf(proto);
            }
        } catch (err) { /* not in this engine */ }
    }
    slotIntrinsics = slots;
    return found;
}

/** True for a frozen language built-in shared with generated code. */
function isIntrinsic(value) {
    if (!isObject(value)) return false;
    if (intrinsics === null) {
        if (!Object.isFrozen(Object)) return false; // lockdown has not run
        intrinsics = collectIntrinsics();
    }
    // Check membership first: Object.isFrozen on a generated Proxy would invoke its traps.
    return intrinsics.has(value) && Object.isFrozen(value);
}

/** True for a built-in function that must keep its receiver unwrapped to pass an internal-slot check. */
function needsProxy(value) {
    return slotIntrinsics !== null && slotIntrinsics.has(value);
}

/** The first property descriptor for `prop` on `object` or its prototype chain, without invoking getters. */
function findDescriptor(object, prop) {
    let current = object;
    while (current !== null) {
        const descriptor = Reflect.getOwnPropertyDescriptor(current, prop);
        if (descriptor) return descriptor;
        current = Reflect.getPrototypeOf(current);
    }
    return undefined;
}

/** True for the prototype object of a class or constructor function. */
function isClassPrototype(object) {
    const descriptor = Reflect.getOwnPropertyDescriptor(object, 'constructor');
    if (!descriptor || typeof descriptor.value !== 'function') return false;
    try { return descriptor.value.prototype === object; } catch (err) { return false; }
}

/**
 * @param {object} [options]
 * @param {object} [options.guarded] - the object `blocked` applies to: the bot.
 * @param {Iterable<string>} [options.blocked] - properties of it that generated code can not use.
 * @param {Iterable<[Function, string]>} [options.blockedCalls] - host functions generated code can not call
 *   with the guarded object as `this` or an argument, with the name to report.
 * @param {string} [options.name] - what to call it in errors.
 * @returns {{ wrap: Function, unwrap: Function, readOnly: Function }}
 *   wrap(value) is what generated code gets for a host value, unwrap(value) what the host gets for a value from
 *   generated code, readOnly(object) marks a host object as not to be changed and returns it.
 */
export function makeMembrane({ guarded = null, blocked = [], blockedCalls = [], name = 'bot' } = {}) {
    blocked = new Set(blocked);
    blockedCalls = new Map(blockedCalls);
    const sealed = new WeakSet();
    // for each direction: real object -> its proxy, and proxy -> the real object
    const outside = { proxies: new WeakMap(), reals: new WeakMap() }; // host objects, as generated code sees them
    const inside = { proxies: new WeakMap(), reals: new WeakMap() }; // generated code's objects, as the host sees them

    const isShared = real => sealed.has(real) ||
        (typeof real === 'function' && Object.hasOwn(real, 'prototype')) || isClassPrototype(real);

    const check = (real, prop, writing) => {
        if (real === guarded && blocked.has(prop))
            throw new Error(`${name}.${String(prop)} is not available in generated code.`);
        if (writing && isShared(real))
            throw new TypeError(`Can not change ${String(prop)}: this object is shared and is read-only in generated code.`);
    };

    const refuseWrite = (prop) => {
        throw new TypeError(`Can not change ${String(prop)}: ${name}.${String(prop)} is not available in generated code; built-in setters and prototypes are read-only.`);
    };

    // Refuse assignments that would run a setter on the real object or its prototype chain (such as
    // Object.prototype.__proto__'s), or that would change a function's prototype link or name __proto__.
    // Defining properties does not run a setter, but the names __proto__ and prototype are still refused.
    const checkSet = (isHost, real, prop) => {
        if (!isHost) return;
        if (prop === '__proto__' || (typeof real === 'function' && prop === 'prototype')) refuseWrite(prop);
        const descriptor = findDescriptor(real, prop);
        if (descriptor && typeof descriptor.set === 'function' && isIntrinsic(descriptor.set)) refuseWrite(prop);
    };
    const checkDefine = (isHost, real, prop) => {
        if (isHost && (prop === '__proto__' || (typeof real === 'function' && prop === 'prototype'))) refuseWrite(prop);
    };

    /** True when `fn` is the value of `prop` on `object` or anywhere along its prototype chain. */
    const methodIs = (object, prop, fn) => {
        let current = object;
        while (current !== null) {
            const descriptor = Reflect.getOwnPropertyDescriptor(current, prop);
            if (descriptor && 'value' in descriptor && descriptor.value === fn) return true;
            current = Reflect.getPrototypeOf(current);
        }
        return false;
    };

    const blockedMethods = new WeakMap();
    const blockedMethodName = (fn) => {
        if (!guarded || !isObject(fn)) return null;
        if (blockedMethods.has(fn)) return blockedMethods.get(fn);
        let found = null;
        for (const prop of blocked) {
            if (methodIs(guarded, prop, fn)) { found = prop; break; }
        }
        blockedMethods.set(fn, found);
        return found;
    };

    // Both EventEmitter meta-events expose the host's listener functions.
    const listenerMethods = new WeakMap();
    const isListenerRegistration = (fn) => {
        if (!guarded || !isObject(fn)) return false;
        if (listenerMethods.has(fn)) return listenerMethods.get(fn);
        const found = ['on', 'addListener', 'prependListener', 'once', 'prependOnceListener']
            .some(prop => methodIs(guarded, prop, fn));
        listenerMethods.set(fn, found);
        return found;
    };

    /** The proxy that stands for `real` on the other side. `to` wraps what leaves through it, `from` what enters. */
    const proxyFor = (real, side, to, from, is_host) => {
        let proxy = side.proxies.get(real);
        if (proxy) return proxy;
        // a stand-in target, so the proxy invariants never pin the real object's properties. A bound function
        // can be called and constructed and has no fixed properties of its own
        const target = typeof real === 'function' ? function () {}.bind() : Array.isArray(real) ? [] : {};
        const guard = is_host ? check : () => {};
        proxy = new Proxy(target, {
            get(_target, prop) {
                guard(real, prop, false);
                const value = Reflect.get(real, prop);
                if (is_host && sealed.has(real) && isObject(value)) sealed.add(value);
                return to(value);
            },
            set(_target, prop, value) {
                guard(real, prop, true);
                checkSet(is_host, real, prop);
                return Reflect.set(real, prop, from(value));
            },
            has(_target, prop) {
                if (is_host && real === guarded && blocked.has(prop)) return false;
                return Reflect.has(real, prop);
            },
            deleteProperty(_target, prop) {
                guard(real, prop, true);
                return Reflect.deleteProperty(real, prop);
            },
            defineProperty(_target, prop, descriptor) {
                guard(real, prop, true);
                checkDefine(is_host, real, prop);
                const copy = { ...descriptor };
                for (const key of ['value', 'get', 'set']) if (key in copy) copy[key] = from(copy[key]);
                return Reflect.defineProperty(real, prop, copy);
            },
            ownKeys(target) {
                const keys = Reflect.ownKeys(real).filter(key => !(is_host && real === guarded && blocked.has(key)));
                for (const key of Reflect.ownKeys(target)) if (!keys.includes(key)) keys.push(key); // an array's length
                return keys;
            },
            getOwnPropertyDescriptor(target, prop) {
                if (is_host && real === guarded && blocked.has(prop)) return undefined;
                const descriptor = Reflect.getOwnPropertyDescriptor(real, prop);
                const fixed = Reflect.getOwnPropertyDescriptor(target, prop);
                if (!descriptor) return fixed;
                // Static setters can mutate process-wide state even when called without a receiver.
                if (is_host && descriptor.set && isShared(real)) descriptor.set = undefined;
                for (const key of ['value', 'get', 'set']) if (key in descriptor) descriptor[key] = to(descriptor[key]);
                // proxy invariants: only what the stand-in has as fixed (an array's length) may be reported so
                descriptor.configurable = fixed?.configurable ?? true;
                if (fixed && !fixed.configurable && 'writable' in descriptor) descriptor.writable = fixed.writable;
                return descriptor;
            },
            getPrototypeOf() {
                const proto = Reflect.getPrototypeOf(real);
                // the compartment's own built-in prototypes are frozen and shared by both sides
                return proto === null || isIntrinsic(proto) ? proto : to(proto);
            },
            setPrototypeOf() { return false; },
            // freezing a proxy would freeze nothing real, and must not be reported as done
            preventExtensions() { return false; },
            apply(_target, self, args) {
                const selfReal = from(self);
                const argReals = args.map(from);
                if (is_host && guarded) {
                    if (selfReal === guarded) {
                        const blockedProp = blockedMethodName(real);
                        if (blockedProp !== null)
                            throw new Error(`${name}.${blockedProp} is not available in generated code.`);
                        if (isListenerRegistration(real)) {
                            const event = args[0];
                            // Do not let the host coerce a different event name after this check.
                            if (typeof event !== 'string' && typeof event !== 'symbol')
                                throw new TypeError('Only string and symbol event names are available in generated code.');
                            if (event === 'newListener' || event === 'removeListener')
                                throw new Error(`${name}.${event} is not available in generated code.`);
                        }
                    }
                    const blockedCall = blockedCalls.get(real);
                    if (blockedCall && (selfReal === guarded || argReals.includes(guarded)))
                        throw new Error(`${blockedCall} is not available in generated code.`);
                }
                let result;
                try { result = Reflect.apply(real, selfReal, argReals); }
                catch (err) { throw to(err); }
                return to(result);
            },
            construct(_target, args, new_target) {
                let result;
                try { result = Reflect.construct(real, args.map(from), new_target === proxy ? real : from(new_target)); }
                catch (err) { throw to(err); }
                return to(result);
            },
        });
        side.proxies.set(real, proxy);
        side.reals.set(proxy, real);
        return proxy;
    };

    /** A host value, for generated code. */
    function wrap(value) {
        if (!isObject(value)) return value;
        if (value === process || value === globalThis || value === Function || value === globalThis.eval)
            throw new TypeError('Host capability is not available in generated code.');
        if (value === Error || value === initialError) value = Error.prototype.constructor;
        if (inside.reals.has(value)) return inside.reals.get(value); // generated code's own, coming home
        if (outside.reals.has(value)) return value; // already wrapped
        // Shared frozen built-ins cross bare so their arguments stay proxies and the traps below still apply.
        // Methods that require an internal slot keep being proxied so that calling them unwraps their receiver.
        if (isIntrinsic(value) && !needsProxy(value)) return value;
        return proxyFor(value, outside, wrap, unwrap, true);
    }

    /** A value from generated code, for the host. */
    function unwrap(value) {
        if (!isObject(value)) return value;
        if (outside.reals.has(value)) {
            const real = outside.reals.get(value);
            // A host callback runs without the apply trap and may receive the real bot as `this`.
            if (typeof real === 'function') {
                const prop = blockedMethodName(real);
                if (prop !== null || blockedCalls.has(real) || isListenerRegistration(real))
                    throw new TypeError('This host function is not available as a callback in generated code.');
            }
            return real;
        }
        if (inside.reals.has(value)) return value;
        if (isIntrinsic(value) && !needsProxy(value)) return value; // shared frozen built-in
        // Never call a method (such as `then`) on a generated value here, and never hand a host function to it:
        // that would give generated code a capability from this side of the membrane. Proxying it keeps every
        // interaction (including awaiting a generated promise) inside the membrane.
        return proxyFor(value, inside, unwrap, wrap, false);
    }

    function readOnly(object) {
        if (isObject(object)) sealed.add(object);
        return object;
    }

    return { wrap, unwrap, readOnly };
}
