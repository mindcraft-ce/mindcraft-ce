// SPDX-License-Identifier: CC0-1.0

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

    // Remove complete reasoning blocks.
    content = content.replace(/<think>[\s\S]*?<\/think>/gi, '');

    // Qwen templates can emit a closing marker without an opening one.
    const closeIndex = content.toLowerCase().lastIndexOf('</think>');
    if (closeIndex !== -1) {
        content = content.slice(closeIndex + '</think>'.length);
    }

    // An unfinished reasoning block has no final answer yet.
    const openIndex = content.toLowerCase().lastIndexOf('<think>');
    if (openIndex !== -1) {
        content = content.slice(0, openIndex);
    }

    return content.trim();
}
