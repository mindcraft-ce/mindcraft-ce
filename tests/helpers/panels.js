// The MindServer page's sections (src/mindcraft/public/panels.js and those beside it) for tests that run them without a browser.
import { pageFunctions, pageText } from './page_script.js';

const escaped = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/**
 * Functions of panels.js, made to run here with the page's own small helpers in scope.
 * @param {string[]} names
 * @param {object} [scope] - stand-ins for what else they use
 * @param {string} [file] - the script they are in
 */
export function panels(names, scope = {}, file = 'panels.js') {
    return pageFunctions(pageText(file), names, Object.assign({
        esc: value => String(value ?? '').replace(/[&<>"']/g, c => escaped[c]),
        pretty: name => String(name || '').replace(/_/g, ' '),
    }, scope));
}

/** What a reader sees of some markup: its words, with the spaces between them made one. */
export const text = html => html.replace(/<br>/g, ' ').replace(/<[^>]*>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
