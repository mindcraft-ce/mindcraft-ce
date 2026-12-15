// SPDX-License-Identifier: CC0-1.0
// Puts a stop check at the top of every loop in model-written code.
//
// A loop that never awaits holds the thread: no timer can fire and no stop command can be read until it ends.
// The check reads `bot.interrupt_code`, which is true once the action is stopped or past its deadline, and
// throws, so the loop ends and the error unwinds the rest of the code with it. The check goes at the top of
// each loop's body, so a loop that catches errors inside its body still can't go round again.
//
// The code is parsed with ESLint's own parser (espree), which is already used to lint it. The checks are put
// in on the lines where the loops are, so line numbers in lint messages and errors still match the code
// the model wrote. Code that doesn't parse is handed back as it is, for the lint or the run to report.
import { createRequire } from 'node:module';

// Found through ESLint, so it is the copy ESLint itself installed.
const espree = createRequire(import.meta.resolve('eslint'))('espree');

const LOOPS = new Set(['ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement']);

export const LOOP_CHECK = 'if (bot.interrupt_code) throw new Error("Code interrupted.");';

/**
 * Adds a stop check at the top of every loop body in a function body.
 * @param {string} body - the body of an async function (it may use `await` and `return`); `bot` is in scope
 * @param {string} [check] - the statement to put in each loop
 * @returns {string} the body with the checks in, or as it was if it doesn't parse
 */
export function guardLoops(body, check = LOOP_CHECK) {
    const head = '(async () => {\n';
    const tail = '\n})';
    const source = head + body + tail;
    let tree;
    try {
        tree = espree.parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
    } catch {
        return body;
    }
    const inserts = [];
    visit(tree, node => {
        if (!LOOPS.has(node.type)) return;
        const inner = node.body;
        if (inner.type === 'BlockStatement') {
            inserts.push([inner.start + 1, ` ${check}`]);
        } else {
            // A loop body without braces gets them, with the check inside.
            inserts.push([inner.start, `{ ${check} `]);
            inserts.push([inner.end, ' }']);
        }
    });
    // From the end back, so each position still points where it did.
    inserts.sort((a, b) => b[0] - a[0]);
    let guarded = source;
    for (const [at, text] of inserts) guarded = guarded.slice(0, at) + text + guarded.slice(at);
    return guarded.slice(head.length, guarded.length - tail.length);
}

function visit(node, each) {
    if (Array.isArray(node)) {
        for (const item of node) visit(item, each);
        return;
    }
    if (!node || typeof node.type !== 'string') return;
    each(node);
    for (const [key, value] of Object.entries(node)) {
        if (key !== 'loc' && key !== 'range' && value && typeof value === 'object') visit(value, each);
    }
}
