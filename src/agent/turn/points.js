// The turn: a message becomes a reply and actions (docs/framework.md). What the agent's modules can stand in
// of it, each as a pipeline.
import { definePipeline } from '../framework/index.js';

/**
 * A message that has come in for the agent, offered to its modules once, where it comes in: a player's chat in
 * `agent.receiveMessage` (translated, before it goes into history or waits on the listen cooldown), and anything
 * else in `agent.handleMessage` (the system, the bot itself, another bot). Run with `(source, message)`; it
 * answers `true` when a module took the message, and anything else when none did (message.js, `offerMessage`).
 * - `answer`: a module that answers a message itself, in place of the model. It answers `true` without calling
 *   `next`, and the message never reaches history or the model.
 *
 * What a module only watches (every message that came in, and whether it was taken) it observes here.
 */
export const MESSAGE = definePipeline({ name: 'message', about: 'A message that has come in for the agent, which a module may take', bands: ['answer'] });

/**
 * The agent's turn at a message: the model answering one that is in history (`agent.answerMessage`, run with
 * `(source, message, ...)`), or a command a player typed or ran from the MindServer page being run
 * (`agent.runUserCommand`, run with `(source, commandName, ...)`). It lasts until whatever it led to is done.
 * - `turn`: what lasts for as long as the turn.
 */
export const TURN = definePipeline({ name: 'turn', about: 'The agent answering a message or running a player\'s command', bands: ['turn'] });

/**
 * Words the bot says: an answer routed to whoever it is for (`agent.routeResponse`, run with `(to, message)`), or
 * words said in open chat with no one named (`agent.openChat`, run with `(null, message)`). It answers where the
 * words went: `'chat'` (open chat, or whispered to the players `only_chat_with` names), `'bot'` (another bot's
 * conversation, which never reaches the game's chat), or null when nothing was said (the bot was told to be
 * quiet). A refusal keeps the words back, and answers null.
 * - `words`: what the bot says, and whether it says it.
 */
export const REPLY = definePipeline({ name: 'reply', about: 'Words the bot says, to someone or to everyone', bands: ['words'], refused: () => null });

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
