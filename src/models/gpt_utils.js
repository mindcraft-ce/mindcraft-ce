// SPDX-License-Identifier: CC0-1.0
import { withoutThinking } from './thinking.js';

/**
 * Return only a Qwen message's final assistant content.
 *
 * Qwen reasoning can appear inside <think> tags in message.content or in a
 * separate reasoning_content field. The separate field is intentionally never
 * used: private reasoning must not become executable Mindcraft instructions.
 *
 * Some serving templates include the opening <think> token in the prompt, so
 * generated content may contain the reasoning followed only by </think>.
 *
 * @param {object} message OpenAI-compatible assistant message.
 * @returns {string} Final assistant content, or an empty string if none exists.
 */
export function extractQwenFinalAnswer(message) {
    const raw = message?.content;
    let content = '';

    if (typeof raw === 'string') {
        content = raw;
    } else if (Array.isArray(raw)) {
        content = raw
            .filter(part => part && (part.type === 'text' || part.type === 'output_text'))
            .map(part => typeof part.text === 'string' ? part.text : '')
            .join('');
    }

    return withoutThinking(content).trim();
}
