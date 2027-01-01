// What the bot has, for whoever needs a number and not the whole inventory.

/**
 * How many pieces of food the bot carries, of what it eats by itself. What its auto-eat leaves alone (rotten flesh, raw
 * chicken) is not counted, since a bag of it doesn't keep the bot fed.
 * @param {object} bot
 * @param {object} [foods] - the game's food table, by item name
 */
export function foodCarried(bot, foods = bot.registry?.foodsByName ?? {}) {
    const leftAlone = bot.autoEat?.opts?.bannedFood ?? [];
    return bot.inventory.items().filter(item => foods[item.name] && !leftAlone.includes(item.name)).reduce((total, item) => total + item.count, 0);
}
