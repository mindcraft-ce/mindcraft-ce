// The armor plugin (mineflayer-armor-manager), with its answer to a pickup made safe.
//
// The plugin puts a piece of armor on a moment after the bot picks it up, and waits for no answer, so a failure would be
// an error nobody handles, which ends the process. The server may refuse the move, or the piece may have left the bag
// again. So the pickup is answered here, the way the plugin does it, with the failure caught and the piece tried again a
// little later. The rest of the plugin is as it was.
import armorManager from 'mineflayer-armor-manager';
import { isArmor } from 'mineflayer-armor-manager/dist/lib/isArmor.js';
import { equipItem } from 'mineflayer-armor-manager/dist/lib/equipItem.js';

const IN_BAG_MS = 100;  // for the piece to reach the bag, as the plugin waits
const AGAIN_MS = 2000;
const TRIES = 3;

/** Loads the plugin on a bot (`bot.loadPlugin(armorPlugin)`). */
export function armorPlugin(bot) {
    const others = new Set(bot.listeners('playerCollect'));
    armorManager(bot);
    for (const listener of bot.listeners('playerCollect')) if (!others.has(listener)) bot.removeListener('playerCollect', listener);
    bot.on('playerCollect', (collector, collected) => {
        if (collector.username !== bot.username) return;
        const item = collected.getDroppedItem();
        if (item && isArmor(item)) setTimeout(() => void putOn(bot, item), IN_BAG_MS);
    });
}

async function putOn(bot, item, tries = TRIES) {
    try {
        await equipItem(bot, item.type);
    } catch (error) {
        if (tries > 1) setTimeout(() => void putOn(bot, item, tries - 1), AGAIN_MS);
        else console.warn(`Could not put on the ${item.name} picked up: ${error.message}`);
    }
}
