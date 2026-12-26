// Who a message is from.
//
// Every message the agent handles names its source: a player's name, another bot's, the bot's own (it prompts
// itself), "system", or the MindServer page's user.
import convoManager from '../conversation.js';

// The name the MindServer page sends chat and commands under when its user has not given one.
const PAGE_DEFAULT_NAME = 'ADMIN';

/**
 * Who a message is from.
 * @param {object} agent - the agent the message is for
 * @param {any} source - who the message names as its sender: the source a message comes in with (`MESSAGE`), or
 *   the one a turn is taken for (`TURN`, points.js)
 * @returns {'player'|'bot'|'self'|'system'|'admin'|'unknown'} `bot` is another of this MindServer's agents;
 *   `admin` is the MindServer page's user under its default name, who is not in the game (a player of that name
 *   who is in the game is a player); `unknown` is a source that is no name at all
 */
export function originOf(agent, source) {
    if (typeof source !== 'string' || !source) return 'unknown';
    if (source === 'system') return 'system';
    if (source === agent?.name) return 'self';
    if (convoManager.isOtherAgent(source)) return 'bot';
    if (source === PAGE_DEFAULT_NAME && !agent?.bot?.players?.[source]) return 'admin';
    return 'player';
}
