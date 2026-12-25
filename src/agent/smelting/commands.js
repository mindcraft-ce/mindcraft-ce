// The commands smelting adds for the model: loading a furnace and leaving it, coming back for what is done,
// and asking what is smelting where. `!smeltItem` and `!clearFurnace` are the stock commands, and
// reach the same module through the skills they call.
//
// Each command finds the bot's smelting through the SMELT_WAY slot (library/points.js), so it always uses the
// way set up for the bot it is run for.
import { ask } from '../framework/index.js';
import { SMELT_WAY } from '../library/points.js';
import { asAction } from '../action/as_action.js';
import { withLines } from '../turn/result.js';

const OFF = 'Smelting is off (set smelting to true in settings.js).';

/** The commands, as `{action, command}` for the COMMANDS registry. */
export function smeltingCommands() {
    const way = agent => ask(agent.bot, SMELT_WAY);
    return [
        { action: true, command: {
            name: '!loadFurnace',
            description: 'Load a furnace with an item to smelt and the fuel for it, and leave it working while you do something else, '
                + 'as a player does with a long smelt. Puts in up to a stack; the rest go in when you collect. Says when it will be done. '
                + 'Use !smeltItem instead when you need the result right away.',
            params: {
                'item_name': { type: 'ItemName', description: 'The name of the input item to smelt.' },
                'num': { type: 'int', description: 'How many to smelt in all.', domain: [1, Number.MAX_SAFE_INTEGER] },
            },
            perform: asAction('loadFurnace', async (agent, itemName, num) => {
                if (!way(agent)) return OFF;
                return await way(agent).loadFurnace(agent.bot, itemName, num);
            }),
        } },
        { action: true, command: {
            name: '!collectFurnace',
            description: 'Go back to the furnaces you left smelting, take out what is done, and put in more of what was to be smelted.',
            params: {},
            perform: asAction('collectFurnace', async agent => {
                if (!way(agent)) return OFF;
                return await way(agent).collectFurnace(agent.bot);
            }),
        } },
        { action: false, command: {
            name: '!furnaces',
            description: 'List what you left smelting in furnaces, and when each should be done.',
            params: {},
            perform: agent => (way(agent) ? way(agent).furnacesText(agent.bot) : OFF),
        } },
    ];
}

/**
 * Adds the "should be done" lines to a result the model is about to read, the way fair play adds what world
 * memory noticed. Each job is mentioned once.
 */
export function withReadyNotes(result, notes) {
    if (!notes.length || result == null) return result;
    const add = text => (typeof text === 'string' ? withLines(text, notes) : text);
    if (typeof result === 'string') return add(result);
    if (typeof result !== 'object') return result;
    return { ...result, text: add(result.text), message: add(result.message) };
}
