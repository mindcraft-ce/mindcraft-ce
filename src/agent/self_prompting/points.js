// The agent's own goal, as the turn, the conversations and the history ask for it (docs/framework.md).
import { ask, defineSlot } from '../framework/index.js';
import { STOPPED } from '../self_prompter.js';

/**
 * What the agent is when it has no self-prompting: it never has a goal, and asking it for one says so. It is
 * shaped like the self-prompter (src/agent/self_prompter.js), so a caller asks the same things of either.
 */
export const NO_SELF_PROMPTING = Object.freeze({
    state: STOPPED,
    prompt: '',
    isActive: () => false,
    isPaused: () => false,
    isStopped: () => true,
    start: () => 'This agent has no self-prompting.',
    setPromptPaused() {},
    handleLoad: () => Promise.resolve(),
    update() {},
    stop: () => Promise.resolve(),
    pause: () => Promise.resolve(),
    stopLoop: () => Promise.resolve(),
    shouldInterrupt: () => false,
    handleUserPromptedCmd() {},
});

/**
 * The agent's self-prompter: the goal it set itself with `!goal`, and the loop that prompts it toward that goal
 * while it is idle. The self_prompting module answers. With no answer, `NO_SELF_PROMPTING`.
 */
export const SELF_PROMPTER = defineSlot({
    name: 'self_prompter', about: 'The goal the agent set itself, and the loop that prompts it toward it',
    fallback: NO_SELF_PROMPTING,
});

/** The agent's self-prompter, or `NO_SELF_PROMPTING`. Ask when it is needed: the module may come and go. */
export const selfPrompterOf = agentOrBot => ask(agentOrBot, SELF_PROMPTER);
