// Fair play as a module of the agent: when it is on, and what it sets up, right after the modes are.
//
// What it installs:
//   1. In each world and dimension the bot comes to: the perception service, and the fair answers to
//      world.js's queries, so every search answers only from what the bot can see. With world memory on
//      (memory/install.js, installed first), the perception is memory's, so a search also finds what the bot
//      remembers seeing.
//   2. For the model: a sentence added to an empty-handed search explaining that "not found" now means
//      "not seen".
// With `fair_play: "off"` (the default, also when the setting is absent) nothing is installed.
import { defineModule, runAlone } from '../framework/index.js';
import { resolvePolicy } from './policy.js';
import { cameraIsFair } from './vision_rule.js';
import { createPerception } from '../perception/perception.js';
import { fairQueries, registerFairPlay } from './fair_queries.js';
import { WORLD_QUERIES } from '../library/world_queries.js';
import { withSearchHint } from './commands.js';

/** Fair play, as a module of the agent (docs/framework.md). */
export const fairPlay = defineModule({
    name: 'fair_play',
    about: 'The bot plays by what a player can know: every search answers only from what it can see',
    // Off unless `fair_play` names a mode; a profile's own `fair_play` wins for its bot.
    enabled: (config, profile) => resolvePolicy({ ...config, ...profile }).mode !== 'off',
    // Whether the camera is fair under the settings, which the command list and the vision settings read.
    shares: ['vision_rule.js'],
    setup,
});

/**
 * Sets fair play up on an agent by hand: a test, a live scene, a host of its own.
 * @param {object} agent - the CE Agent, after initModes
 * @param {object} [options] - the module's options (see `setup`), and `config`, the settings to read
 *   `fair_play` from; the profile's own win
 * @returns {object|null} the fair-play handle (also stored on agent.fairPlay), or null when off
 */
export const installFairPlay = (agent, options) => runAlone(fairPlay, agent, options);

/**
 * @param {object} ctx - the module's context, after initModes. Its options: `perceptionOptions`, passed on to
 *   createPerception
 * @returns {object} the fair-play handle (also stored on agent.fairPlay)
 */
function setup(ctx) {
    const { agent, config } = ctx;
    const { perceptionOptions = {} } = ctx.options;
    const policy = resolvePolicy({ ...config, ...ctx.profile });
    const bot = agent.bot;

    // An empty-handed search gets one sentence explaining what "not found" means under fair play.
    if (agent.actions?.runAction) {
        const runAction = agent.actions.runAction.bind(agent.actions);
        agent.actions.runAction = async (label, fn, options) => withSearchHint(await runAction(label, fn, options), { remembers: Boolean(agent.worldMemory) });
    }

    const handle = {
        policy,
        perception: null,
        dimension: null,
    };

    // Every search behind world.js answers from what this bot has seen, once it is in the world: until a
    // perception is registered for the bot, the fair queries answer as the raw ones do.
    ctx.provide(WORLD_QUERIES, fairQueries);
    const seeWith = perception => {
        handle.perception = perception;
        registerFairPlay(bot, { perception, policy });
    };
    if (agent.worldMemory) {
        // World memory opens a perception for each world and dimension, under these same rules, and stops it.
        ctx.own(agent.worldMemory.onPerception(perception => {
            handle.dimension = bot.game?.dimension ?? null;
            seeWith(perception);
        }));
    } else {
        // Each world and dimension the bot comes to gets a perception of its own, stopped when the bot leaves it.
        ctx.at('scope', life => {
            const perception = createPerception({ bot, rules: policy, ...perceptionOptions });
            life.own(() => perception.stop());
            handle.dimension = bot.game?.dimension ?? null;
            seeWith(perception);
        });
        ctx.listen(bot, 'end', () => handle.perception?.stop());
    }

    agent.fairPlay = handle;
    ctx.own(() => { if (agent.fairPlay === handle) delete agent.fairPlay; });
    console.log(`[fair play] ${policy.mode} mode is on.`);
    if (config.allow_vision && !cameraIsFair(agent.prompter?.profile ?? {}, config))
        console.warn('[fair play] The camera is off (!lookAtPlayer, !lookAtPosition and native_vision): it draws dark caves and night as if in daylight.');
    return handle;
}
