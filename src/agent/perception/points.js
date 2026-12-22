// Where the agent's modules meet over what the bot may know (docs/framework.md).
import { defineSlot } from '../framework/index.js';

/**
 * The rules of sight the bot plays under (rules.js `sightRules`, with whatever else the policy holds). Fair play
 * answers with its policy. With no answer nothing limits what the bot may know, and a module that looks for
 * itself (world memory's recorder) goes by rules of its own.
 */
export const SIGHT_RULES = defineSlot({ name: 'sight_rules', about: 'The rules of sight the bot plays under' });

/**
 * What the bot perceives under those rules in the world it is in now (perception.js `createPerception`), or
 * null: before the first spawn, and when no rules are in force. It is another one in each world and dimension,
 * so ask each time and keep none. World memory answers when it is on, since the perception then answers from
 * what memory holds too; otherwise whoever answers the rules does.
 */
export const PERCEPTION = defineSlot({ name: 'perception', about: 'What the bot perceives, under the rules of sight, where it is now' });
