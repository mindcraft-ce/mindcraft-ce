// The bot's body: what its hands do, as pipelines (docs/framework.md).
//
// These are mineflayer's own methods. Everything calls them through the bot (the skills, mineflayer's plugins,
// code the model writes), so a module that stands in a band here, or observes one, is in the way of all of them,
// and no module replaces a method of the bot itself.
//
// Below every band is the method as the bot had it when the pipeline was put on: at its first spawn, or as soon as
// its plugins were in for the item it uses.
import { definePipeline } from '../framework/index.js';

/** A pipeline over one of the bot's methods, there from the lifetime `at` on: the first spawn, unless told otherwise. */
const ofBot = (name, method, about, bands, { at = 'firstSpawn', ...more } = {}) =>
    definePipeline({ name, about, bands, method: { of: agent => agent.bot, name: method, at }, ...more });

/**
 * `bot.openBlock(block)`: what every way of opening a container block goes through (a chest, a furnace, a
 * barrel), so one observer of it sees every container the bot opens. World memory observes it, to record what
 * was inside.
 * - `reach`: whether the block is one the bot may open from where it stands. Nothing stands here yet.
 */
export const OPEN_BLOCK = ofBot('open_block', 'openBlock', 'Opens a block that has a window', ['reach']);

// ---- The item in the hand ----
//
// These are put on when the bot's plugins are in, before its first spawn. Mindcraft's check that the action calling
// has not been cancelled (src/agent/action_context.js) goes on at the first spawn, so it is outside them: a use a
// stopped action asks for is dropped before it gets here, and is not taken for an item in use.

/**
 * `bot.activateItem(offHand)`: the item in the hand put to use (a bow drawn, a shield raised in the off hand, a meal
 * begun). Not async in mineflayer, and it stays a plain call.
 * - `protect`: whether it may be used now. Nothing stands here yet.
 * - `hand`: what the hand is busy with (src/agent/hand.js), noted as the item goes to use. The tick reflexes. It is
 *   the innermost band, so a use that was refused or stopped is not noted. A raised shield is lowered first for a use
 *   in the main hand, which is refused when the shield may not be let go of.
 */
export const ACTIVATE_ITEM = ofBot('activate_item', 'activateItem', 'Uses the held item', ['protect', 'hand'], { sync: true, at: 'plugins' });
/**
 * `bot.deactivateItem()`: the item in use let go of (a bow's arrow loosed, a shield lowered). A plain call too.
 * - `protect`: whether it may be let go of now. Nothing stands here yet. One that keeps the call from going on leaves
 *   the item in use, on the server and in the hand's record. If it ends a use of the main hand some other way (the
 *   bot turned to another slot, say), it tells the record so: `noteItemRelease` (src/agent/hand.js).
 * - `hand`: the hand noted as free, as the let-go goes out. The tick reflexes.
 */
export const DEACTIVATE_ITEM = ofBot('deactivate_item', 'deactivateItem', 'Lets go of the item in use', ['protect', 'hand'], { sync: true, at: 'plugins' });
/**
 * `bot.consume()`: the food in hand eaten, to the end of the meal. mineflayer starts it itself, not through
 * `activateItem`.
 * - `protect`: whether it may be eaten now. Nothing stands here yet.
 * - `hand`: a raised shield lowered first, as for `activateItem`, and the hand held for the meal. The tick reflexes.
 */
export const CONSUME = ofBot('consume', 'consume', 'Eats the food in hand', ['protect', 'hand'], { at: 'plugins' });
/**
 * `bot.autoEat.eat(...)`: a meal the auto-eat plugin starts by itself. One passed up answers `false`.
 * - `moment`: whether now is a time to eat: not in a fight, and not with a hostile in reach. The tick reflexes.
 * - `hand`: the hand held for the whole meal. It is inside `moment`, so a meal passed up holds nothing. The tick
 *   reflexes.
 */
export const EAT = definePipeline({
    name: 'eat', about: 'Eats, when the auto-eat finds the bot hungry', bands: ['moment', 'hand'],
    method: { of: agent => agent.bot?.autoEat, name: 'eat', at: 'plugins' },
});
