// The turn: a message becomes a reply and actions (docs/framework.md). What the agent's modules can stand in
// of it, each as a pipeline.
import { definePipeline } from '../framework/index.js';

/**
 * The words of a result as the model is about to read them: `(text) => text`. Run by `readByModel` (result.js)
 * where a command's result goes into the conversation, and where a tool's result becomes the message the model
 * gets.
 *
 * What a module has to tell the model in passing is added here and nowhere else. An action's result is not
 * always read: a mode's is thrown away, and so is that of a command a player typed. A note that is told once
 * waits here until something is read. It waits likewise past a result whose words are parsed again by code (a
 * building inspection's grid), which is not run through here: a line under it would break the parse.
 * - `notes`: what the bot noticed along the way.
 * - `hint`: what the result means, in a sentence, where its own words would mislead (a search that found
 *   nothing, under fair play). Innermost, so it comes right after the result's own words.
 */
export const RESULT = definePipeline({ name: 'result', about: 'The words of a result the model is about to read', bands: ['notes', 'hint'], sync: true });
