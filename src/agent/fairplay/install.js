// Fair play as a module of the agent: when it is on, and what it sets up, right after the modes are.
//
// What it sets up:
//   1. Its rules of sight, answered to whoever looks on the bot's behalf (perception/points.js): world memory
//      records under them.
//   2. In each world and dimension the bot comes to: what the bot perceives there. With world memory on, memory
//      opens it, so a search also finds what the bot remembers seeing; without, fair play makes its own.
//   3. The fair answers to world.js's queries, so every search answers only from what the bot can see.
//   4. For the model: a sentence added to an empty-handed search explaining that "not found" now means
//      "not seen".
// With `fair_play: "off"` (the default, also when the setting is absent) nothing is set up.
import { ask, defineModule, runAlone } from '../framework/index.js';
import { resolvePolicy } from './policy.js';
import { cameraIsFair } from './vision_rule.js';
import { createPerception } from '../perception/perception.js';
import { fairPlayOf, fairQueries, registerFairPlay, unregisterFairPlay } from './fair_queries.js';
import { WORLD_QUERIES } from '../library/world_queries.js';
import { withSearchHint } from './commands.js';
import { WORLD_MEMORY } from '../memory/points.js';
import { PERCEPTION, SIGHT_RULES } from '../perception/points.js';
import { RESULT } from '../turn/points.js';

/** Fair play, as a module of the agent (docs/framework.md). */
export const fairPlay = defineModule({
    name: 'fair_play',
    about: 'The bot plays by what a player can know: every search answers only from what it can see',
    // Off unless `fair_play` names a mode; a profile's own `fair_play` wins for its bot.
    enabled: (config, profile) => resolvePolicy({ ...config, ...profile }).mode !== 'off',
    // Whether the camera is fair under the settings, which the command list and the vision settings read.
    shares: ['vision_rule.js'],
    settings: ['fair_play', 'fair_play_custom'],
    // Whether memory opens each world or fair play does is asked as the bot comes to it.
    follows: ['world_memory'],
    setup,
});

/**
 * Sets fair play up on an agent by hand: a test, a live scene, a host of its own. Fair play alone. To have world
 * memory as well on a bot already in the world, set the two up together (`runTogether`, naming
 * both): memory opens the world the moment it is set up, under the rules of sight in force then.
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

    // An empty-handed search gets one sentence explaining what "not found" means under fair play, where the
    // model reads of it.
    ctx.intercept(RESULT, 'hint', (next, text) => withSearchHint(next(text), { remembers: Boolean(ask(bot, WORLD_MEMORY)) }));

    const handle = {
        policy,
        perception: null,
        dimension: null,
    };

    // The rules of sight in force, for whoever looks on the bot's behalf: world memory records under them.
    ctx.provide(SIGHT_RULES, policy);
    // Every search behind world.js answers from what this bot has seen, once it is in the world: until a
    // perception is registered for the bot, the fair queries answer as the raw ones do.
    ctx.provide(WORLD_QUERIES, fairQueries);

    // What the bot perceives in the world it is in. With world memory on, memory opens it for each world and
    // dimension, since it answers from what memory holds too; without it, fair play makes its own.
    ctx.at('scope', life => {
        if (ask(bot, WORLD_MEMORY)) return;
        const perception = createPerception({ bot, rules: policy, ...perceptionOptions });
        life.own(() => perception.stop());
        life.listen(bot, 'end', () => perception.stop());
        life.provide(PERCEPTION, perception);
    });
    // Every spawn, once each module has done what a new world asks of it, the perception in force is what the
    // fair queries answer from. The kernel undoes it at the next spawn, which does it again, and when fair play
    // is taken off the agent.
    ctx.at('spawn', life => {
        const perception = ask(bot, PERCEPTION);
        // Only a bot set up by hand gets here: world memory alone first, which opened this world under no rules.
        if (!perception) throw new Error('world memory opened this world before fair play\'s rules of sight were in force: set the two up together (runTogether)');
        handle.perception = perception;
        handle.dimension = bot.game?.dimension ?? null;
        registerFairPlay(bot, { perception, policy });
        life.own(() => { if (fairPlayOf(bot)?.perception === perception) unregisterFairPlay(bot); });
    });

    agent.fairPlay = handle;
    ctx.own(() => { if (agent.fairPlay === handle) delete agent.fairPlay; });
    console.log(`[fair play] ${policy.mode} mode is on.`);
    if (config.allow_vision && !cameraIsFair(agent.prompter?.profile ?? {}, config))
        console.warn('[fair play] The camera is off (!lookAtPlayer, !lookAtPosition and native_vision): it draws dark caves and night as if in daylight.');
    return handle;
}
