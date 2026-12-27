// Tries one model for real: a single small request, through the same provider code a bot asks it with, with one tool
// offered. It says whether the model answered, whether it called the tool, how long it took and what it cost.
import { createModel, selectAPI } from './_model_map.js';
import { sendToolRequest, supportsNativeTools } from './_tool_request.js';
import { isFailureReply } from './failure_replies.js';
import { withoutThinking } from './thinking.js';
import { UsageMeter } from './usage.js';

const TOOL = { type: 'function', function: {
    name: 'holdItem', description: 'Hold an item from your inventory in your hand.',
    parameters: { type: 'object', properties: { item: { type: 'string', description: 'The item\'s name' } }, required: ['item'], additionalProperties: false },
} };
const SYSTEM = 'You are a bot in Minecraft. You act by calling the tools you are given.';
const ASKED = 'You carry a torch and a stone_pickaxe. Hold the pickaxe.';

/**
 * @param {string|object} given - the model as a profile names it
 * @param {object} [options]
 * @param {object|null} [options.pricing] - `model_pricing`, for a provider that gives no cost
 * @param {number} [options.timeoutMs]
 * @returns {Promise<{answered: boolean, tool: boolean|null, text: string, ms: number, cost: number|null, tokens: number,
 *   error: string|null}>} `tool` is whether it called the tool, or null when its provider is given none; `cost` is
 *   null when nobody knows it. Never rejects
 */
export async function testModel(given, { pricing = null, timeoutMs = 45000, make = profile => createModel(selectAPI(profile)), now = Date.now } = {}) {
    const result = { answered: false, tool: null, text: '', ms: 0, cost: null, tokens: 0, error: null };
    const meter = new UsageMeter({}, { now });
    const began = now();
    let timer;
    try {
        const model = meter.instrument(make(typeof given === 'object' ? structuredClone(given) : given), pricing);
        const turns = [{ role: 'user', content: ASKED }], tools = supportsNativeTools(model);
        const signal = AbortSignal.timeout(timeoutMs);
        const [text, calls] = await Promise.race([
            tools ? sendToolRequest(model, turns, SYSTEM, [TOOL], null, { signal, role: 'task' }) : model.sendRequest(turns, SYSTEM).then(reply => [reply, []]),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`No answer in ${Math.round(timeoutMs / 1000)} seconds.`)), timeoutMs); }),
        ]);
        if (isFailureReply(text)) throw new Error(text);
        result.text = String(withoutThinking(text) ?? '').trim().slice(0, 300);
        result.tool = tools ? (calls ?? []).some(call => call.name === TOOL.function.name) : null;
        result.answered = Boolean(result.text) || result.tool === true;
        if (!result.answered) result.error = 'It answered with nothing.';
    } catch (error) { result.error = error?.message || String(error); }
    finally { clearTimeout(timer); }
    result.ms = now() - began;
    const usage = meter.snapshot();
    result.tokens = usage.tokens_last_hour;
    if (usage.calls && !usage.unpriced_calls && !result.error) result.cost = usage.session_cost_usd;
    return result;
}
