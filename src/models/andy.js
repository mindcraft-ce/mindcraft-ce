import settings from '../agent/settings.js';
import { hasKey, getKey } from '../utils/keys.js';
import { strictFormat } from '../utils/text.js';
import { BRAIN_DISCONNECTED, NO_RESPONSE_DATA, THOUGHT_TOO_HARD } from './failure_replies.js';

export const ANDY_API_URL = 'https://andy.mindcraft-ce.com';
export const ANDY_KEYS_URL = `${ANDY_API_URL}/keys`;
export const ANDY_ANONYMOUS_NOTICE = `Andy is on the free anonymous limit. Get a free key at ${ANDY_KEYS_URL} to raise it.`;

const OPEN_THINK = '<think>';
const CLOSE_THINK = '</think>';

function stripThinkBlocks(text) {
    let cleaned = text;
    let changed = false;
    const firstOpen = cleaned.indexOf(OPEN_THINK);
    const firstClose = cleaned.indexOf(CLOSE_THINK);
    if (firstClose !== -1 && (firstOpen === -1 || firstClose < firstOpen)) {
        cleaned = cleaned.slice(firstClose + CLOSE_THINK.length);
        changed = true;
    }
    if (cleaned.includes(OPEN_THINK) && cleaned.includes(CLOSE_THINK)) {
        cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/g, '');
        changed = true;
    }
    if (cleaned.includes(OPEN_THINK)) {
        return { text: cleaned, hasUnclosed: true };
    }
    return { text: changed ? cleaned.trim() : cleaned, hasUnclosed: false };
}

function waitForRetry(delayMs, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason ?? new DOMException('This operation was aborted', 'AbortError'));
            return;
        }
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal.reason ?? new DOMException('This operation was aborted', 'AbortError'));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, delayMs);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

// Keep batches comfortably below provider-specific item limits while still
// reducing the request burst during examples/skill initialization.
const MAX_EMBEDDING_BATCH_SIZE = 64;

/**
 * The configured Andy key, treating the keys.example.json placeholder as absent. A placeholder left in
 * keys.json does not hide a key set in the environment.
 */
export function andyAPIKey() {
    const real = key => key && key !== 'optional' ? key : null;
    return real(hasKey('ANDY_API_KEY') ? getKey('ANDY_API_KEY') : null) ?? real(process.env.ANDY_API_KEY);
}

/** Whether this environment has a real Andy key. */
export function hasAndyAPIKey() {
    return !!andyAPIKey();
}

/** Whether a profile or any of its role models selects the Andy API. */
export function usesAndyAPI(profile) {
    if (!profile || typeof profile !== 'object') return false;
    if (profile.api === 'andy') return true;
    return ['model', 'brain_model', 'task_model', 'rp_model', 'code_model', 'vision_model', 'embedding'].some((name) => {
        const value = profile[name];
        if (!value) return false;
        if (typeof value === 'string') return value === 'andy' || value.startsWith('andy/');
        if (typeof value !== 'object' || Array.isArray(value)) return false;
        if (value.api === 'andy') return true;
        return typeof value.model === 'string' && (value.model === 'andy' || value.model.startsWith('andy/'));
    });
}

/** The one startup warning, or null when Andy has a key or no profile uses it. */
export function andyKeyWarning(profiles) {
    if (hasAndyAPIKey()) return null;
    if (!Array.isArray(profiles) || !profiles.some(usesAndyAPI)) return null;
    return [
        'Andy API: running without ANDY_API_KEY, so this bot uses anonymous access.',
        '  Anonymous limit: 6 requests a minute, 120 a day.',
        `  Get a free key at ${ANDY_KEYS_URL}`,
        '  Add it to keys.json as "ANDY_API_KEY" for 30 requests a minute and 2,000 a day.',
    ].join('\n');
}

export class Andy {
    static prefix = 'andy';

    constructor(model_name, url, params) {
        this.model_name = model_name || 'auto';
        this.params = params;
        this.base_url = url || ANDY_API_URL;
        this.chat_endpoint = '/api/v1/chat/completions';
        this.embedding_endpoint = '/api/v1/embeddings';
        this.embedding_queue = Promise.resolve();
        this.rateLimitNotified = false;
        this.rateLimitNotice = null;
    }

    /** Give this model a way to say one line in game when the anonymous limit is hit. */
    setRateLimitNotice(handler) {
        this.rateLimitNotice = typeof handler === 'function' ? handler : null;
    }

    // Keep the server's 429 reason and tell the player once per bot session.
    // Retries and backoff stay exactly as they were.
    noteRateLimit(err) {
        if (err?.status !== 429) return;
        if (hasAndyAPIKey() || this.rateLimitNotified) return;
        console.warn(`Andy API rate limit: ${err?.serverMessage || err?.message}`);
        if (this.rateLimitNotice) {
            try {
                if (this.rateLimitNotice(ANDY_ANONYMOUS_NOTICE) === false) return;
            } catch (noticeError) {
                console.warn('Could not send the Andy key notice in game:', noticeError?.message || noticeError);
            }
        }
        this.rateLimitNotified = true;
    }

    async sendRequest(turns, systemMessage, signal) {
        let model = this.model_name || 'auto';
        let messages = [{ role: 'system', content: systemMessage }].concat(strictFormat(turns));

        const maxAttempts = 5;
        let attempt = 0;
        let finalRes = null;

        while (attempt < maxAttempts) {
            signal?.throwIfAborted();
            attempt++;
            console.log(`Awaiting Andy API response... (model: ${model}, attempt: ${attempt})`);
            let res;
            try {
                const data = await this.send(this.chat_endpoint, {
                    model,
                    messages,
                    stream: false,
                    ...(this.params || {})
                }, {signal});
                signal?.throwIfAborted();
                if (data?.choices?.[0]?.message?.content) {
                    res = data.choices[0].message.content;
                } else {
                    res = NO_RESPONSE_DATA;
                }
            } catch (err) {
                signal?.throwIfAborted();
                if (String(err?.code || '').startsWith('budget_')) {
                    throw err;
                }
                if (String(err?.message || '').toLowerCase().includes('context length') && turns.length > 1) {
                    console.log('Context length exceeded, trying again with shorter context.');
                    return await this.sendRequest(turns.slice(1), systemMessage, signal);
                }
                console.log(err);
                this.noteRateLimit(err);
                const status = err?.status;
                const retryable = status === 429 || (status >= 500 && status < 600) || !status;
                if (retryable && attempt < maxAttempts) {
                    const delayMs = Math.min(1000 * 2 ** (attempt - 1), 10000);
                    console.log(`Andy API request failed (${status ?? 'network error'}), retrying in ${delayMs}ms...`);
                    await waitForRetry(delayMs, signal);
                    continue;
                }
                res = BRAIN_DISCONNECTED;
            }

            const parsed = stripThinkBlocks(res);
            if (parsed.hasUnclosed) {
                console.warn('Partial <think> block detected. Re-generating...');
                continue;
            }
            finalRes = parsed.text;
            break;
        }

        if (finalRes == null) {
            console.warn('Could not get a valid response after max attempts.');
            finalRes = THOUGHT_TOO_HARD;
        }
        return finalRes;
    }
    
    async sendVisionRequest(messages, systemMessage, imageBuffer, signal) {
        signal?.throwIfAborted();
        const payloadMessages = [
            { role: 'system', content: systemMessage },
            ...strictFormat(messages),
            // The prompt goes in once, as the system message; the turn with the image carries only the image.
            {
                role: 'user',
                content: [
                    {
                        type: 'image_url',
                        image_url: {
                            url: `data:image/jpeg;base64,${imageBuffer.toString('base64')}`
                        }
                    }
                ]
            }
        ];

        const data = await this.send(this.chat_endpoint, {
            model: this.model_name,
            messages: payloadMessages,
            stream: false,
            ...(this.params || {})
        }, {signal});
        signal?.throwIfAborted();

        const content = data?.choices?.[0]?.message?.content;

        if (typeof content !== 'string') {
            throw new Error('Andy vision API returned no text');
        }

        const parsed = stripThinkBlocks(content);
        if (parsed.hasUnclosed || !parsed.text.trim()) {
            throw new Error('Andy vision API returned no complete description');
        }
        return parsed.text.trim();
    }

    async embed(text) {
        const embeddings = await this.embedMany([text]);
        return embeddings[0];
    }

    async embedMany(texts) {
        if (!Array.isArray(texts)) {
            throw new TypeError('Andy embeddings require an array of texts.');
        }
        if (texts.length === 0) return [];

        const request = this.embedding_queue.then(async () => {
            const embeddings = [];
            for (let start = 0; start < texts.length; start += MAX_EMBEDDING_BATCH_SIZE) {
                const batch = texts.slice(start, start + MAX_EMBEDDING_BATCH_SIZE);
                const data = await this.send(this.embedding_endpoint, { model: this.model_name, input: batch });
                if (!Array.isArray(data?.data) || data.data.length !== batch.length) {
                    throw new Error('Andy API embeddings not available.');
                }

                // OpenAI-compatible providers normally return `index`; use it
                // when valid so an out-of-order response cannot pair an
                // embedding with the wrong example or skill document. Keep a
                // positional fallback for older compatible providers that omit
                // the field entirely.
                const hasIndexes = data.data.every(item => Number.isInteger(item?.index));
                const ordered = hasIndexes
                    ? [...data.data].sort((a, b) => a.index - b.index)
                    : data.data;
                if (hasIndexes && ordered.some((item, index) => item.index !== index)) {
                    throw new Error('Andy API returned invalid embedding indexes.');
                }
                if (ordered.some(item => !Array.isArray(item?.embedding))) {
                    throw new Error('Andy API embeddings not available.');
                }
                embeddings.push(...ordered.map(item => item.embedding));
            }
            return embeddings;
        });
        this.embedding_queue = request.catch(() => {});
        return await request;
    }

    async send(endpoint, body, { signal } = {}) {
        const url = new URL(endpoint, this.base_url);
        const headers = { 'Content-Type': 'application/json' };
        const sharingAllowed = settings.andy_data_sharing === true && url.origin === ANDY_API_URL;
        if (sharingAllowed) headers['X-Mindcraft-Data-Log'] = 'allowed';
        const apiKey = andyAPIKey();
        if (apiKey) {
            headers['Authorization'] = `Bearer ${apiKey}`;
        }
        const request = new Request(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            // A custom header would otherwise be forwarded when a request redirects.
            redirect: sharingAllowed ? 'error' : 'follow',
            signal
        });
        const res = await fetch(request);
        if (!res.ok) {
            let code = '';
            let serverMessage = '';
            try {
                const payload = await res.json();
                code = payload?.error?.code || '';
                serverMessage = payload?.error?.message || '';
            } catch {
                // A non-JSON error still carries its HTTP status.
            }
            const err = new Error(serverMessage ? `Andy API status: ${res.status}: ${serverMessage}` : `Andy API status: ${res.status}`);
            err.status = res.status;
            err.code = code;
            err.serverMessage = serverMessage;
            throw err;
        }
        return await res.json();
    }
}
