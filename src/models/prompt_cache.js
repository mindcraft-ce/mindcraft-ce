// Prompt caching for Claude's requests: the native tool path (_tool_request.js) and the text path the legacy
// !command mode uses (claude.js).
//
// Claude reads a repeated start of a request from its cache, at a tenth of the input price or less, but only
// up to a block marked with cache_control. Every request is laid out from what changes least to what changes
// most (prompt_layout.js, for every model):
//
//   tools  ->  system prompt  ->  the conversation so far  ->  the fresh block (sent once, never again)
//
// and the four markers allowed go at:
//
// - the last tool: the tool list changes only when the tool set does, so a new goal in the system prompt
//   still finds the tools in the cache;
// - the system prompt;
// - the last block of the conversation that the next request will send again. In a tool loop the next
//   request is this one plus a turn or two, so it reads everything up to here and writes only what is new;
// - the end of the conversation before the bot's latest turn, which is where the request before this one put
//   its last marker. Claude looks back only about 20 blocks from a marker for an earlier entry, so a step
//   that adds more (many parallel tool calls, each with its result) would miss it and write the whole history
//   again; this marker reads it whatever the step added.
//
// The fresh block is new on every request and never sent again, so it is left after the last marker: writing
// it to the cache would cost a premium for nothing. On the text path only a request with a fresh block is
// marked, as only those are turns of a conversation; one sent once (the memory summary) would pay to write
// what is never read. A marker on less than a model's minimum (512 tokens on the
// newest models, more on some older ones) is ignored by the API without an error.
import settings from '../agent/settings.js';
import { isFreshTurn } from './prompt_layout.js';

// prompt_caching: "5m" (the default) keeps an entry 5 minutes from its last use, "1h" an hour, "off" marks
// nothing. Reading an entry renews it, so "5m" is enough while a bot is busy; "1h" suits a bot that is
// spoken to with long pauses, at twice the price for each write.
const markers = { '5m': { type: 'ephemeral' }, '1h': { type: 'ephemeral', ttl: '1h' } };

// Content blocks that may carry a marker. A thinking block may not, and an empty or blank text block is refused.
const markable = new Set(['text', 'image', 'tool_use', 'tool_result', 'document']);

let warned = false;

// A value it doesn't know caches as "5m", with one warning: throwing would stop every request to Claude.
export function cacheMarker(setting = settings.prompt_caching) {
    if (setting === undefined || setting === null || setting === true) return markers['5m'];
    if (setting === 'off' || setting === false) return null;
    if (!markers[setting]) {
        if (!warned) console.warn(`prompt_caching must be "5m", "1h" or "off", not ${JSON.stringify(setting)}; using "5m".`);
        warned = true;
        return markers['5m'];
    }
    return markers[setting];
}

// Mark the block a message ends on, if it can carry a marker. Returns whether it did.
function markMessage(message, marker) {
    if (typeof message.content === 'string') {
        if (!message.content.trim()) return false;
        message.content = [{ type: 'text', text: message.content, cache_control: marker }];
        return true;
    }
    if (!Array.isArray(message.content)) return false;
    for (let i = message.content.length - 1; i >= 0; i--) {
        const block = message.content[i];
        if (!markable.has(block?.type) || (block.type === 'text' && !block.text?.trim())) continue;
        message.content = message.content.map((b, j) => j === i ? { ...b, cache_control: marker } : b);
        return true;
    }
    return false;
}

// Adds cache markers to an Anthropic Messages request body and returns it. A fresh block at the end
// (prompt_layout.js) is sent once only, and so are the last `uncachedTail` messages before it (a closing turn).
// The body's own messages are replaced, not changed in place.
export function markForCache(body, { uncachedTail = 0, setting } = {}) {
    const marker = cacheMarker(setting);
    if (!marker) return body;
    if (Array.isArray(body.tools) && body.tools.length)
        body.tools = [...body.tools.slice(0, -1), { ...body.tools.at(-1), cache_control: marker }];
    if (typeof body.system === 'string' && body.system.trim())
        body.system = [{ type: 'text', text: body.system, cache_control: marker }];
    if (Array.isArray(body.messages)) {
        body.messages = body.messages.map(message => ({ ...message }));
        const tail = uncachedTail + (isFreshTurn(body.messages.at(-1)) ? 1 : 0);
        // From the last message the next request repeats, back to the first that can carry a marker.
        let marked = -1;
        for (let i = body.messages.length - 1 - tail; i >= 0; i--)
            if (markMessage(body.messages[i], marker)) { marked = i; break; }
        // And where the request before this one put its last marker: the end of the conversation before the
        // bot's latest turn.
        const latest = body.messages.findLastIndex((message, i) => i < marked && message.role === 'assistant');
        for (let i = latest - 1; i >= 0; i--)
            if (markMessage(body.messages[i], marker)) break;
    }
    return body;
}

// A turn of a text request as content blocks, a system note as the user's turn it becomes. The text path
// formats a conversation with strictFormat, which joins a turn to the one before it when both are the user's.
// Joined into one string, a turn that comes later (a player typing before the bot answers a system note) would
// change the text a marker was on, and the cache would miss from there. As a block of its own, it leaves the
// marked block as it was.
export function asBlocks(turn) {
    if (typeof turn?.content !== 'string' || !['user', 'system'].includes(turn.role)) return turn;
    const text = (turn.role === 'system' ? 'SYSTEM: ' : '') + turn.content.trim();
    return { ...turn, role: 'user', content: [{ type: 'text', text }] };
}

// Marks a text request body for the cache and puts the fresh block after the conversation, as a last block of
// its own in the last user turn, past the marker (or as a user turn of its own after the bot's). The text path
// formats the conversation first, which would merge the fresh block into the turn before it, so claude.js
// takes it off and hands it here. Returns the body; its own messages are replaced, not changed.
export function markTextRequest(body, { fresh = '', setting } = {}) {
    body = markForCache(body, { setting });
    if (!fresh) return body;
    const messages = body.messages.map(message => ({ ...message }));
    const last = messages.at(-1);
    if (last?.role !== 'user') messages.push({ role: 'user', content: fresh });
    else {
        const prior = typeof last.content === 'string'
            ? (last.content.trim() ? [{ type: 'text', text: last.content }] : [])
            : last.content.filter(block => block?.type !== 'text' || block.text?.trim());
        last.content = [...prior, { type: 'text', text: fresh }];
    }
    body.messages = messages;
    return body;
}
