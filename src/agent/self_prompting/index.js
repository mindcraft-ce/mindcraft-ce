// Self-prompting as a module: `!goal`, which has the agent prompt itself toward a goal it set.
//
// The self-prompter itself is src/agent/self_prompter.js. What the module adds is where it stands: it is made
// here rather than by the agent, its commands are its own, and its clock is its own. Everything else asks for it
// through the SELF_PROMPTER slot (points.js).
import { defineModule } from '../framework/index.js';
import { COMMANDS } from '../commands/points.js';
import { SelfPrompter } from '../self_prompter.js';
import { goalCommands } from './commands.js';
import { SELF_PROMPTER } from './points.js';

// How often the self-prompter checks whether to prompt again: the agent's own tick.
const TICK_MS = 300;

export const selfPrompting = defineModule({
    name: 'self_prompting',
    about: 'The agent\'s goal: !goal sets one, and the agent prompts itself toward it while idle',
    // No `enabled`: every agent has it.
    setup,
});

function setup(ctx) {
    const prompter = new SelfPrompter(ctx.agent);
    ctx.provide(SELF_PROMPTER, prompter);
    for (const command of goalCommands) ctx.register(COMMANDS, command, { action: true });
    // The loop is started again once the agent has been idle a while; it is counted from the bot's first spawn.
    let clock = null;
    ctx.at('firstSpawn', life => {
        let last = Date.now();
        clock = life.every(TICK_MS, () => {
            const now = Date.now();
            // One error here must not end the clock, nor reach the process as an uncaught one.
            try { prompter.update(now - last); } catch (error) { console.error('Error in the self-prompter\'s update:', error); }
            last = now;
        });
        // The bot's connection keeps the process alive, not this.
        clock?.unref?.();
    });
    // Once the agent is exiting the loop is not started again: the modules are saving.
    ctx.at('end', () => clearInterval(clock));
    // Taken off the agent, its loop stops with it.
    ctx.own(() => {
        prompter.stop(false).catch(error => console.error('Self-prompting did not stop:', error?.message || error));
    });
    return prompter;
}

export default selfPrompting;
