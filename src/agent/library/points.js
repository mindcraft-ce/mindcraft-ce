// The questions the skills in this folder ask of the agent's modules: one slot each (docs/framework.md).
//
// A skill that can be done another way asks its slot first. With no module answering, the stock skill runs. A
// module answers with `ctx.provide`.
//
// The slots live here rather than in skills.js on purpose: skills.js is handed to generated code, so a way of
// answering there would let that code change an answer.
import { defineSlot } from '../framework/index.js';

/**
 * Another way of smelting: `{ smeltItem(bot, itemName, num), clearFurnace(bot) }`, each answering true or false as
 * the skill does. Those two are all that is asked of an answer.
 *
 * The stock smeltItem stands at an open furnace until it is done. The smelting module (src/agent/smelting/)
 * answers with a way that loads a free furnace, shuts it and comes back.
 */
export const SMELT_WAY = defineSlot({ name: 'smelt_way', about: 'Another way to smelt, and to empty a furnace, than standing at it' });
