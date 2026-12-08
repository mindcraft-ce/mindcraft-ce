import { strictFormat } from '../utils/text.js';

// A thinking model's reasoning, kept apart from its answer.
const REASONING = /<think>([\s\S]*?)<\/think>/g;

// An answer that comes back empty is asked for once more before the reasoning stands in for it: a model
// that put its whole answer in its reasoning usually doesn't do it twice, and reasoning can hold commands
// the model was only thinking about.
const EMPTY_ANSWER_RETRIES = 1;

// The reasoning of a reply, for when it is all there is: its <think> blocks, or else the reasoning Ollama
// sends apart from the reply (`message.thinking`).
function reasoningOf(content, thinking) {
    const blocks = [...content.matchAll(REASONING)].map(match => match[1].trim()).filter(Boolean);
    if (blocks.length > 0) return blocks.join('\n');
    return typeof thinking === 'string' ? thinking.trim() : '';
}

export class Ollama {
    static prefix = 'ollama';
    constructor(model_name, url, params) {
        this.model_name = model_name;
        this.params = params;
        this.url = url || 'http://127.0.0.1:11434';
        this.chat_endpoint = '/api/chat';
        this.embedding_endpoint = '/api/embed';
    }

    async sendRequest(turns, systemMessage, imageBuffer = null) {
        let model = this.model_name || 'sweaterdog/andy-4:micro-q8_0';
        let messages = strictFormat(turns.map(turn => ({ ...turn })));
        messages.unshift({ role: 'system', content: systemMessage });
        if (imageBuffer) {
            messages.push({ role: 'user', content: systemMessage, images: [imageBuffer.toString('base64')] });
        }
        const maxAttempts = 5;
        let attempt = 0;
        let finalRes = null;
        let emptyAnswers = 0;

        while (attempt < maxAttempts) {
            attempt++;
            console.log(`Awaiting ${this.constructor.prefix} response... (model: ${model}, attempt: ${attempt})`);
            let res;
            let thinking = '';
            try {
                let apiResponse = await this.send(this.chat_endpoint, {
                    model: model,
                    messages: messages,
                    stream: false,
                    ...(this.params || {})
                });
                if (typeof apiResponse?.message?.content !== 'string') {
                    throw new Error('Ollama returned no chat message.');
                }
                res = apiResponse.message.content;
                thinking = apiResponse.message.thinking;
            } catch (err) {
                if (err.message.toLowerCase().includes('context length') && turns.length > 1) {
                    console.log('Context length exceeded, trying again with shorter context.');
                    return await this.sendRequest(turns.slice(1), systemMessage, imageBuffer);
                }
                console.log(err);
                const retryable = err.status === 429 || (err.status >= 500 && err.status < 600) || !err.status;
                if (retryable && attempt < maxAttempts) {
                    const delayMs = Math.min(1000 * 2 ** (attempt - 1), 10000);
                    console.log(`Ollama request failed (${err.status ?? 'network error'}), retrying in ${delayMs}ms...`);
                    await new Promise(resolve => setTimeout(resolve, delayMs));
                    continue;
                }
                res = 'My brain disconnected, try again.';
            }

            const hasOpenTag = res.includes("<think>");
            const hasCloseTag = res.includes("</think>");

            if ((hasOpenTag && !hasCloseTag)) {
                console.warn("Partial <think> block detected. Re-generating...");
                if (attempt < maxAttempts) continue;
            }
            if (hasCloseTag && !hasOpenTag) {
                res = '<think>' + res;
            }
            const reply = res;
            if (hasOpenTag && hasCloseTag) {
                res = res.replace(REASONING, '').trim();
            }
            if (res.trim() === '') {
                if (emptyAnswers < EMPTY_ANSWER_RETRIES && attempt < maxAttempts) {
                    emptyAnswers++;
                    console.warn('Empty answer outside the reasoning. Re-generating...');
                    continue;
                }
                res = reasoningOf(reply, thinking) || res;
            }
            finalRes = res;
            break;
        }

        if (finalRes == null) {
            console.warn("Could not get a valid response after max attempts.");
            finalRes = 'I thought too hard, sorry, try again.';
        }
        return finalRes;
    }

    async embed(text) {
        let model = this.model_name || 'embeddinggemma';
        let body = { model: model, input: text };
        let res = await this.send(this.embedding_endpoint, body);
        const embedding = res?.embeddings?.[0];
        if (!Array.isArray(embedding)) throw new Error('Ollama returned no embedding.');
        return embedding;
    }

    async send(endpoint, body, {signal} = {}) {
        const url = new URL(endpoint, this.url);
        let method = 'POST';
        let headers = new Headers({ 'Content-Type': 'application/json' });
        if (this.apiKey) headers.set('Authorization', `Bearer ${this.apiKey}`);
        const request = new Request(url, { method, headers, body: JSON.stringify(body), signal });
        const res = await fetch(request);
        if (!res.ok) {
            const data = await res.json().catch(() => null);
            const err = new Error(`Ollama status ${res.status}${data?.error ? ': ' + data.error : ''}`);
            err.status = res.status;
            throw err;
        }
        return await res.json();
    }

    async sendVisionRequest(messages, systemMessage, imageBuffer) {
        return await this.sendRequest(messages, systemMessage, imageBuffer);
    }
}
