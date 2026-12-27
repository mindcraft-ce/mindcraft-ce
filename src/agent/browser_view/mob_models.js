// Which of prismarine-viewer's mob models a mob is drawn with. The library has them for the mobs of 1.16. A mob it has none for is drawn as the one it looks most like, where there is one, and by the library
// as a plain box otherwise.
const DRAWN_AS = {
    // newer kinds of older mobs, and those that go by a name of their own
    trader_llama: 'llama', bogged: 'skeleton', parched: 'skeleton', glow_squid: 'squid', giant: 'zombie', illusioner: 'evoker', mannequin: 'player',
    spectral_arrow: 'arrow', furnace_minecart: 'minecart', spawner_minecart: 'minecart',
};
const BOAT = /_(chest_)?(boat|raft)$/;

/**
 * @param {string|undefined} name - the mob's, as the game in play has it
 * @returns {string|undefined} the model's
 */
export const mobModelOf = name => DRAWN_AS[name] ?? (BOAT.test(name) ? 'boat' : name);
