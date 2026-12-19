import Anthropic from '@anthropic-ai/sdk';
import { strictFormat } from '../utils/text.js';
import { getKey } from '../utils/keys.js';
import { markTextRequest, asBlocks } from './prompt_cache.js';
import { isFreshTurn } from './prompt_layout.js';
import { defaultClaudeMaxTokens } from './claude_limits.js';
import { BRAIN_DISCONNECTED, NO_CLAUDE_RESPONSE, VISION_UNSUPPORTED } from './failure_replies.js';

function requestSignal(options) {
    return options?.signal ?? (typeof options?.addEventListener === 'function' ? options : undefined);
}

export class Claude {
    static prefix = 'anthropic';
    constructor(model_name, url, params) {
        this.model_name = model_name;
        this.params = params || {};

        let config = {};
        if (url)
            config.baseURL = url;
        
        config.apiKey = getKey('ANTHROPIC_API_KEY');

        this.anthropic = new Anthropic(config);
    }

    async sendRequest(turns, systemMessage, _imageBuffer = null, requestOptions = {}) {
        const signal = requestSignal(requestOptions);
        // A request with a fresh block (prompt_layout.js) is a turn of a conversation, sent again with more, so
        // it is marked for the cache (prompt_cache.js). The fresh block is sent this once: it is kept apart
        // from the conversation, which is formatted and marked, and goes after it. Its user turns stay blocks of
        // their own (asBlocks), so a turn joined to a marked one later leaves the marked text as it was. Requests
        // sent once each (the memory summary, the bot-to-bot check, image descriptions) carry no fresh block and
        // no markers.
        const fresh = isFreshTurn(turns.at(-1)) ? turns.at(-1).content : '';
        const prior = fresh ? turns.slice(0, -1) : turns;
        const messages = fresh && !prior.length ? [] : strictFormat(fresh ? prior.map(asBlocks) : prior);
        // Claude 4.6 and later reject a request that ends on an assistant turn (a prefill), so close it with
        // a user turn, unless the fresh block does. Ported from r77tchan/mindcraft (MIT), as are the retry and
        // refusal handling below.
        const closed = !fresh && messages[messages.length - 1].role === 'assistant';
        if (closed)
            messages.push({role: 'user', content: '_'});
        // The default goes in a copy: the native tool path reads this.params as well, and a default written
        // into it here used to become that path's limit too.
        const params = {...this.params};
        const model = this.model_name || 'claude-sonnet-4-6';
        if (!params.max_tokens) {
            // max_tokens must be greater than thinking.budget_tokens, and older Claude models cap output
            // below the newer default, so the default depends on the model (see claude_limits.js).
            params.max_tokens = defaultClaudeMaxTokens(model, params.thinking?.budget_tokens);
        }
        let request = {
            model,
            system: systemMessage,
            messages: messages,
            ...params
        };
        let res = null;
        try {
            if (fresh) request = markTextRequest(request, { fresh });
            console.log(`Awaiting anthropic response from ${this.model_name}...`)
            // Newer models now and then end a turn with no text at all; one more try fixes it.
            for (let attempt = 1; attempt <= 2; attempt++) {
                const resp = await this.anthropic.messages.create(request, signal ? { signal } : undefined);

                console.log('Received.')
                if (resp.stop_reason === 'refusal') {
                    console.warn('Claude declined to respond:', resp.stop_details?.category ?? 'no category');
                    return "Sorry, I can't respond to that.";
                }
                // The first text block with something in it. A lone tab is a real answer ("nothing to say").
                const textContent = resp.content.find(content => content.type === 'text' && content.text);
                if (textContent) {
                    res = textContent.text;
                    break;
                }
                console.warn(`No text content found in the response (stop_reason ${resp.stop_reason}, attempt ${attempt} of 2).`);
                res = NO_CLAUDE_RESPONSE;
                // A reply cut off at max_tokens would be cut off again.
                if (resp.stop_reason !== 'end_turn') break;
            }
        }
        catch (err) {
            if (signal?.aborted || err?.name === 'AbortError' || err?.code === 'cancelled') throw signal?.reason ?? err;
            if (err.message.includes("does not support image input")) {
                res = VISION_UNSUPPORTED;
            } else {
                res = BRAIN_DISCONNECTED;
            }
            console.log(err);
        }
        return res;
    }

    async sendVisionRequest(turns, systemMessage, imageBuffer, requestOptions = {}) {
        const signal = requestSignal(requestOptions);
        const imageMessages = [...turns];
        // The prompt goes in once, as the system prompt sendRequest adds; the turn with the image carries only the image.
        imageMessages.push({
            role: "user",
            content: [
                {
                    type: "image",
                    source: {
                        type: "base64",
                        media_type: "image/jpeg",
                        data: imageBuffer.toString('base64')
                    }
                }
            ]
        });

        return this.sendRequest(imageMessages, systemMessage, null, requestOptions);
    }

    async embed(text) {
        throw new Error('Embeddings are not supported by Claude.');
    }
}
