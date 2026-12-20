// The look commands: a picture from the bot's eye, described by the vision model. They are the vision module's
// (index.js), so an agent without vision does not have them.
import { visionOf } from './points.js';

// The camera is made once the bot is in the world (index.js): asked before that, the command says so.
const NOT_READY = 'The camera is not ready yet: the bot is not in the world. Try again in a moment.';

export const lookCommands = [
    {
        name: '!lookAtPlayer',
        description: 'Look at a player or look in the same direction as the player.',
        params: {
            'player_name': { type: 'string', description: 'Name of the target player' },
            'direction': {
                type: 'string',
                description: 'How to look ("at": look at the player, "with": look in the same direction as the player)',
            }
        },
        perform: async function(agent, player_name, direction) {
            if (direction !== 'at' && direction !== 'with') {
                return "Invalid direction. Use 'at' or 'with'.";
            }
            if (!visionOf(agent)) return NOT_READY;
            let result = "";
            const actionFn = async () => {
                result = await visionOf(agent)?.lookAtPlayer(player_name, direction) ?? NOT_READY;
            };
            await agent.actions.runAction('action:lookAtPlayer', actionFn);
            return result;
        }
    },
    {
        name: '!lookAtPosition',
        description: 'Look at specified coordinates.',
        params: {
            'x': { type: 'int', description: 'x coordinate' },
            'y': { type: 'int', description: 'y coordinate' },
            'z': { type: 'int', description: 'z coordinate' }
        },
        perform: async function(agent, x, y, z) {
            if (!visionOf(agent)) return NOT_READY;
            let result = "";
            const actionFn = async () => {
                result = await visionOf(agent)?.lookAtPosition(x, y, z) ?? NOT_READY;
            };
            await agent.actions.runAction('action:lookAtPosition', actionFn);
            return result;
        }
    },
];
