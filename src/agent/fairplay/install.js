// Turns fair play on for one agent. Called once from agent.js, right after the modes are set up.
//
// What it installs:
//   1. On spawn (and on a respawn into another dimension): the perception service, and the fair query
//      provider for world.js, so every search answers only from what the bot can see. With world memory on
//      (memory/install.js, installed first), the perception is memory's, so a search also finds what the bot
//      remembers seeing.
//   2. For the model: a sentence added to an empty-handed search explaining that "not found" now means
//      "not seen".
// With `fair_play: "off"` (the default, also when the setting is absent) nothing is installed.
import settings from '../settings.js';
import { resolvePolicy } from './policy.js';
import { cameraIsFair } from './vision_rule.js';
import { createPerception } from '../perception/perception.js';
import { fairQueries, registerFairPlay } from './fair_queries.js';
import { setWorldQueries } from '../library/world_queries.js';
import { withSearchHint } from './commands.js';

/**
 * @param {object} agent - the CE Agent, after initModes
 * @param {object} [options.config] - the settings to read `fair_play` from; the profile's own win
 * @returns {object|null} the fair-play handle (also stored on agent.fairPlay), or null when off
 */
export function installFairPlay(agent, { config = settings, perceptionOptions = {} } = {}) {
    const policy = resolvePolicy({ ...config, ...(agent.prompter?.profile ?? {}) });
    if (policy.mode === 'off') return null;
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

    const seeWith = perception => {
        handle.perception = perception;
        registerFairPlay(bot, { perception, policy });
        setWorldQueries(fairQueries);
    };
    if (agent.worldMemory) {
        // World memory opens a perception for each world and dimension, under these same rules, and stops it.
        agent.worldMemory.onPerception(perception => {
            handle.dimension = bot.game?.dimension ?? null;
            seeWith(perception);
        });
    } else {
        // Each spawn may be a new dimension, which gets a perception of its own.
        const onSpawn = () => {
            const dimension = bot.game?.dimension ?? null;
            if (handle.perception && handle.dimension === dimension) return;
            handle.perception?.stop();
            handle.dimension = dimension;
            seeWith(createPerception({ bot, rules: policy, ...perceptionOptions }));
        };
        bot.on('spawn', onSpawn);
        if (bot.entity?.position && bot.registry) onSpawn(); // already spawned (tests, late install)
        bot.on('end', () => handle.perception?.stop());
    }

    agent.fairPlay = handle;
    console.log(`[fair play] ${policy.mode} mode is on.`);
    if (config.allow_vision && !cameraIsFair(agent.prompter?.profile ?? {}, config))
        console.warn('[fair play] The camera is off (!lookAtPlayer, !lookAtPosition and native_vision): it draws dark caves and night as if in daylight.');
    return handle;
}
