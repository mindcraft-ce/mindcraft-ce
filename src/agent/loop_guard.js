// Puts a stop check at the top of every loop in model-written code.
//
// A loop that never awaits holds the thread: no timer can fire and no stop command can be read until it ends.
// The check reads the bot's `interrupt_code`, which is true once the action is stopped or past its deadline, and
// returns from the function the loop is in, as the check Mindcraft-CE puts after each statement does. A return
// ends the action's own code when the loop is in it, and ends just the call it is in when the loop is in a
// listener or a timer the code left behind: that one can run after the action, when the stop flag still reads
// true, and an error thrown there would reach no one and stop the agent. The check goes at the top of each
// loop's body, so a loop that catches errors inside its body can't keep it from leaving. A loop in a class's
// `static {}` block, where a return can't go, throws instead: that block runs once, inside the code that
// defines the class.
//
// The code is parsed with ESLint's own parser (espree), which is already used to lint it. The checks are put
// in on the lines where the loops are, so line numbers in lint messages and errors still match the code
// the model wrote. Code that doesn't parse is handed back as it is, for the lint or the run to report.
import { createRequire } from 'node:module';

// Found through ESLint, so it is the copy ESLint itself installed.
const espree = createRequire(import.meta.resolve('eslint'))('espree');

const LOOPS = new Set(['ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement']);

// The name the checks read the bot by. The code runner gives it to the code from outside (makeSandboxRunner in
// coder.js), and it is a name the model will not use: code that declares a `bot` of its own, with var, let or const and
// at any depth, would otherwise have the checks read that one, often before it has a value.
export const CHECKED_BOT = '__mc_bot';
export const LOOP_CHECK = `if (${CHECKED_BOT}.interrupt_code) return;`;
// For a loop with no function around it to return from: in a class's static block.
export const LOOP_CHECK_THROWS = `if (${CHECKED_BOT}.interrupt_code) throw new Error("Code interrupted.");`;

// What a loop's check returns from: the nearest of these around it.
const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

/**
 * Adds a stop check at the top of every loop body in a function body.
 * @param {string} body - the body of an async function (it may use `await` and `return`), run where
 *     CHECKED_BOT is the bot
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
    visit(tree, (node, inStaticBlock) => {
        if (!LOOPS.has(node.type)) return;
        const statement = inStaticBlock && check === LOOP_CHECK ? LOOP_CHECK_THROWS : check;
        const inner = node.body;
        if (inner.type === 'BlockStatement') {
            inserts.push([inner.start + 1, ` ${statement}`]);
        } else {
            // A loop body without braces gets them, with the check inside.
            inserts.push([inner.start, `{ ${statement} `]);
            inserts.push([inner.end, ' }']);
        }
    });
    // From the end back, so each position still points where it did.
    inserts.sort((a, b) => b[0] - a[0]);
    let guarded = source;
    for (const [at, text] of inserts) guarded = guarded.slice(0, at) + text + guarded.slice(at);
    return guarded.slice(head.length, guarded.length - tail.length);
}

// Calls `each` with every node, and whether its nearest enclosing function-like scope is a class's static block.
function visit(node, each, inStaticBlock = false) {
    if (Array.isArray(node)) {
        for (const item of node) visit(item, each, inStaticBlock);
        return;
    }
    if (!node || typeof node.type !== 'string') return;
    each(node, inStaticBlock);
    const inside = node.type === 'StaticBlock' ? true : FUNCTIONS.has(node.type) ? false : inStaticBlock;
    for (const [key, value] of Object.entries(node)) {
        if (key !== 'loc' && key !== 'range' && value && typeof value === 'object') visit(value, each, inside);
    }
}
