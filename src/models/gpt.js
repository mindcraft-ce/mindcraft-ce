import OpenAIApi from 'openai';
import { getKey, hasKey } from '../utils/keys.js';
import { strictFormat } from '../utils/text.js';
import { responsesParams } from './openai_responses.js';
import { BRAIN_DISCONNECTED, VISION_UNSUPPORTED } from './failure_replies.js';
import { extractQwenFinalAnswer } from './gpt_utils.js';

// OpenAI's o-series reasoning models (o1, o3, o4-mini, ...), and GPT-5 and every later GPT, reject a stop
// sequence. The family is matched as a whole part of the name, at its start or after a provider prefix
// ("openai/gpt-5", "azure:o3-mini"), so other models whose names hold the same letters or digits ("qwen2.5",
// "gemini-2.5-flash", "yolo3", Azure's "gpt-35-turbo") still get theirs.
const NO_STOP_SEQUENCE = /(?:^|[/:])(?:o\d+|gpt-(?:[5-9]|[12]\d))(?:[-.:/]|$)/i;

function refusesStopSequence(model) {
    return NO_STOP_SEQUENCE.test(model);
}

function appendStopSequence(message, stopSeq) {
    if (typeof message.content === 'string') {
        return { ...message, content: message.content + stopSeq };
    }
    if (Array.isArray(message.content)) {
        const content = [...message.content];
        for (let i = content.length - 1; i >= 0; i--) {
            if ((content[i]?.type === 'input_text' || content[i]?.type === 'text') && typeof content[i].text === 'string') {
                content[i] = { ...content[i], text: content[i].text + stopSeq };
                return { ...message, content };
            }
        }
        return { ...message, content: [...content, { type: 'input_text', text: stopSeq }] };
    }
    return message;
}

export class GPT {
    static prefix = 'openai';
    constructor(model_name, url, params) {
        this.model_name = model_name;
        this.params = params;
        this.url = url; // store so that we know whether a custom URL has been set

        const config = {};
        if (url)
            config.baseURL = url;

        if (hasKey('OPENAI_ORG_ID'))
            config.organization = getKey('OPENAI_ORG_ID');

        config.apiKey = getKey('OPENAI_API_KEY');

        this.openai = new OpenAIApi(config);
    }

    async sendRequest(turns, systemMessage, stop_seq='***') {
        const model = this.model_name || "gpt-5.4-mini";
        let res;

        try {
            console.log('Awaiting openai api response from model', model);
            // if a custom URL is set, use chat.completions
            // because custom "OpenAI-compatible" endpoints likely do not have responses endpoint
            if (this.url) {
                let messages = [{'role': 'system', 'content': systemMessage}].concat(turns);
                messages = strictFormat(messages);
                const pack = {
                    model: model,
                    messages,
                    stop: stop_seq,
                    ...(this.params || {})
                };
                if (refusesStopSequence(model)) {
                    delete pack.stop;
                }
                const completion = await this.openai.chat.completions.create(pack);
                if (completion.choices[0].finish_reason == 'length')
                    console.warn('Model response stopped with finish_reason=length; returning partial response.');
                console.log('Received.');
                const message = completion.choices[0].message;
                // Qwen may include reasoning in <think> tags or a separate reasoning field.
                // Only final assistant content reaches Mindcraft's command parser.
                res = /qwen/i.test(model) ? extractQwenFinalAnswer(message) : message.content;
            }
            // otherwise, use responses
            else {
                let messages = strictFormat(turns);
                messages = messages.map(message => appendStopSequence(message, stop_seq));
                const response = await this.openai.responses.create({
                    model: model,
                    instructions: systemMessage,
                    input: messages,
                    ...responsesParams(this.params)
                });
                console.log('Received.');
                res = response.output_text;
                const stop_seq_index = res.indexOf(stop_seq);
                res = stop_seq_index !== -1 ? res.slice(0, stop_seq_index) : res;
            }
        }
        catch (err) {
            if ((err.message == 'Context length exceeded' || err.code == 'context_length_exceeded') && turns.length > 1) {
                console.log('Context length exceeded, trying again with shorter context.');
                return await this.sendRequest(turns.slice(1), systemMessage, stop_seq);
            } else if (err.message.includes('image_url')) {
                console.log(err);
                res = VISION_UNSUPPORTED;
            } else {
                console.log(err);
                res = BRAIN_DISCONNECTED;
            }
        }
        return res;
    }

    sendVisionRequest(messages, systemMessage, imageBuffer) {
        const imageMessages = [...messages];
        const dataUrl = `data:image/jpeg;base64,${imageBuffer.toString('base64')}`;
        // The prompt goes in once, as the system prompt sendRequest adds; the turn with the image carries only the image.
        imageMessages.push({
            role: "user",
            content: this.url ? [
                {
                    type: "image_url",
                    image_url: { url: dataUrl }
                }
            ] : [
                {
                    type: "input_image",
                    image_url: dataUrl
                }
            ]
        });

        return this.sendRequest(imageMessages, systemMessage);
    }

    async embed(text) {
        if (text.length > 8191)
            text = text.slice(0, 8191);
        const embedding = await this.openai.embeddings.create({
            model: this.model_name || "text-embedding-3-small",
            input: text,
            encoding_format: "float",
        });
        return embedding.data[0].embedding;
    }

}

const sendAudioRequest = async (text, model, voice, url) => {
    const payload = {
        model: model,
        voice: voice,
        input: text
    };

    const config = {};

    if (url)
        config.baseURL = url;

    if (hasKey('OPENAI_ORG_ID'))
        config.organization = getKey('OPENAI_ORG_ID');

    config.apiKey = getKey('OPENAI_API_KEY');

    const openai = new OpenAIApi(config);

    const mp3 = await openai.audio.speech.create(payload);
    const buffer = Buffer.from(await mp3.arrayBuffer());
    const base64 = buffer.toString("base64");
    return base64;
};

export const TTSConfig = {
    sendAudioRequest: sendAudioRequest,
    baseUrl: 'https://api.openai.com/v1',
};
