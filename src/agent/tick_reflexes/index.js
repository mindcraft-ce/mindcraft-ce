// The tick reflexes as a module: what the bot does on every physics tick, whatever else moves it (reflexes.js). A
// ghast's fireball is batted back, a swooping phantom hit, the shield raised against what is shot at the bot; it is
// kept out of lava, holds its sneak at a bridge's edge and gets out of a hollow block. It keeps the record of what
// the hand is busy with (src/agent/hand.js), and passes up a meal in a fight.
//
// What the module adds is where they stand: their handlers and listeners are the module's and stop with it, and what
// they need to know of the hand they learn in the body's pipelines (src/agent/body/points.js).
import { defineModule, runAlone } from '../framework/index.js';
import { startReflexes } from './reflexes.js';

// For an action: a reflex paused while it runs, as it pauses a mode.
export { pauseReflex, unpauseReflex } from './reflexes.js';

export const tickReflexes = defineModule({
    name: 'tick_reflexes',
    about: 'The reflexes on the physics tick: fireballs, phantoms, the shield, lava, edges, hollow blocks',
    // No `enabled`: every agent has them, and each is off while its mode is (self_defense, self_preservation).
    setup(ctx) { startReflexes(ctx, ctx.agent.bot); },
});

/**
 * Sets the tick reflexes up on an agent by hand: a test, a live scene, a host of its own. The bot needs the tick
 * loop (initBot starts it, or `startTickPhase` by hand).
 * @param {object} agent
 * @param {object} [options] - the module's options, and `config`, the settings to go by
 */
export const installTickReflexes = (agent, options) => runAlone(tickReflexes, agent, options);

export default tickReflexes;
