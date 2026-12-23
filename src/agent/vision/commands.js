// The look commands: a picture from the bot's eye, described by the vision model. They are the vision module's
// (index.js), so an agent without vision does not have them.
import { toolResult } from '../tool_result.js';
import { visionOf } from './points.js';

// The camera is made once the bot is in the world (index.js): asked before that, the command says so.
const NOT_READY = 'The camera is not ready yet: the bot is not in the world. Try again in a moment.';

/**
 * A look command's `perform`: `look(vision, ...args)` run as an action, answered with what it says or, when no
 * picture could be taken, with why. Native tool calls use its `structured`, which gives the action's whole result,
 * so the model is told a look that failed did.
 */
function lookAction(name, look, refuse = () => null) {
    const structured = async (agent, ...args) => {
        const refused = refuse(...args) ?? (visionOf(agent) ? null : NOT_READY);
        if (refused) return { ...toolResult('failed', refused), message: refused };
        return await agent.actions.runAction(`action:${name}`, async () => {
            const vision = visionOf(agent);
            return vision ? toolResult('ok', await look(vision, ...args)) : toolResult('failed', NOT_READY);
        });
    };
    const perform = async (agent, ...args) => {
        const ended = await structured(agent, ...args);
        if (ended.interrupted && !ended.timedout) return;
        return ended.message;
    };
    perform.structured = structured;
    return perform;
}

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
        perform: lookAction('lookAtPlayer', (vision, player_name, direction) => vision.lookAtPlayer(player_name, direction),
            (_player_name, direction) => ['at', 'with'].includes(direction) ? null : "Invalid direction. Use 'at' or 'with'."),
    },
    {
        name: '!lookAtPosition',
        description: 'Look at specified coordinates.',
        params: {
            'x': { type: 'int', description: 'x coordinate' },
            'y': { type: 'int', description: 'y coordinate' },
            'z': { type: 'int', description: 'z coordinate' }
        },
        perform: lookAction('lookAtPosition', (vision, x, y, z) => vision.lookAtPosition(x, y, z)),
    },
];
