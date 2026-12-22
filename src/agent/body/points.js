// The bot's body: what its hands do, as pipelines (docs/framework.md).
//
// These are mineflayer's own methods. Everything calls them through the bot (the skills, mineflayer's plugins,
// code the model writes), so a module that stands in a band here, or observes one, is in the way of all of them,
// and no module replaces a method of the bot itself.
//
// Below every band is the method as the bot had it at its first spawn.
import { definePipeline } from '../framework/index.js';

/** A pipeline over one of the bot's methods, there from the first spawn on. */
const ofBot = (name, method, about, bands) => definePipeline({ name, about, bands, method: { of: agent => agent.bot, name: method, at: 'firstSpawn' } });

/**
 * `bot.openBlock(block)`: what every way of opening a container block goes through (a chest, a furnace, a
 * barrel), so one observer of it sees every container the bot opens. World memory observes it, to record what
 * was inside.
 * - `reach`: whether the block is one the bot may open from where it stands. Nothing stands here yet.
 */
export const OPEN_BLOCK = ofBot('open_block', 'openBlock', 'Opens a block that has a window', ['reach']);
