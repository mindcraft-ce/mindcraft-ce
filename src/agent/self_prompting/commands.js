// The goal commands, the self_prompting module's own: they come and go with it.
import convoManager from '../conversation.js';
import { selfPrompterOf } from './points.js';

export const goalCommands = [
    {
        name: '!goal',
        description: 'Set a goal prompt to endlessly work towards with continuous self-prompting.',
        params: {
            'selfPrompt': { type: 'string', description: 'The goal prompt.' },
        },
        perform(agent, prompt) {
            if (agent.prompter?.use_brain) {
                return 'Self-prompting goals are not used in Brain mode; use Brain goals and tasks instead.';
            }
            if (convoManager.inConversation()) {
                selfPrompterOf(agent).setPromptPaused(prompt);
            }
            else {
                selfPrompterOf(agent).start(prompt);
            }
        }
    },
    {
        name: '!endGoal',
        description: 'Call when you have accomplished your goal. It will stop self-prompting and the current action. ',
        perform(agent) {
            // Not waited for: the stop ends the action this command runs in.
            selfPrompterOf(agent).stop();
            return 'Self-prompting stopped.';
        }
    },
];
