// What the agent asks of models, as pipelines a module can stand in (docs/framework.md). Two add to what a model is
// told: its standing instructions, and how things stand now. The third stands round a request once it is put together.
import { definePipeline, run } from '../agent/framework/index.js';

/**
 * The standing instructions of a request: `(text, role)` answers the system prompt, with what a module adds to it.
 * Run once the template is filled in, so a `$WORD` in what a module adds is plain text: by the prompter
 * (`layoutRequest`), and by the agents that put a system prompt together themselves (`instructionsFor`). `role` is who
 * asks: `brain`, `task`, `rp`, `conversation` or `coding`.
 *
 * Providers reuse the unchanged start of a request from one call to the next, and the system prompt is that start. So
 * what is added here must read the same from one request to the next. What changes goes in `SITUATION`.
 * - `notes`: what the bot's owner wants it to know.
 */
export const INSTRUCTIONS = definePipeline({ name: 'instructions', about: 'The standing instructions of a model\'s request', bands: ['notes'], sync: true });

/** A system prompt whose template is filled in, with what the agent's modules add to it for `role`. */
export const instructionsFor = (agent, text, role) => run(agent, INSTRUCTIONS, asWritten, text, role);
const asWritten = text => text;

/**
 * How things stand as a request goes out: `(role)` answers lines of text, which are sent after the conversation with
 * the bot's stats and inventory. They are for this request alone and never kept, so they may change on every call. A
 * module puts its lines after those of `next(role)`, and says nothing for a role that has no use for them. Run by the
 * prompter for every native tool request, and for a text request whose template names `$SITUATION`.
 * - `facts`: what the bot can tell of itself and its place in the world.
 */
export const SITUATION = definePipeline({ name: 'situation', about: 'How things stand, told with a model\'s request', bands: ['facts'], sync: true });

/**
 * One request to a model, from the moment it is put together to its answer. Run by `callModel` (model_call.js) with
 * `(request, send)`: the prompter's native tool requests (`requestTools`), and every plain completion and picture
 * request the usage meter sees (a model's `sendRequest` and `sendVisionRequest`, usage.js). A request made inside
 * another of the same model (a picture request that sends a plain one) is the outer's, and is not run here again.
 * It answers what the model answered, raw, with any `<think>` text still in it (thinking.js): the text for a plain
 * request, and `[text, calls]` for a tool request.
 *
 * `request` is `{ role, kind, model, system, tools, messages }`:
 * - `role`: who asks (`brain`, `task`, `rp`, `conversation`, `coding`, `vision`, `summary`, `classifier`, or `text`
 *   for none); `kind`: `tools` for the native tool path, `text` for a plain completion.
 * - `model`: the model object. `system`: the system prompt as sent. `tools`: the tool list offered, in order.
 * - `messages`: the conversation, before what is sent fresh with it.
 *
 * `send()` sends it. An interceptor passes both on as they are.
 * - `record`: what lasts while the call is out.
 */
export const MODEL_CALL = definePipeline({ name: 'model_call', about: 'A request sent to a model, until its answer', bands: ['record'] });
