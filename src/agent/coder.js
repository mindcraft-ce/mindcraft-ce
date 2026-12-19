import { writeFile, mkdirSync } from 'fs';
import { readFile } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { makeCompartment, lockdown } from './library/lockdown.js';
import { makeSandbox } from './library/sandbox.js';
import {ESLint, Linter} from "eslint";
import { guardLoops } from './loop_guard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const INTERRUPT_CHECK = '; if(bot.interrupt_code) {log(bot, "Code interrupted.");return;}';
const INTERRUPT_CHECK_THROWS = '; if(bot.interrupt_code) {log(bot, "Code interrupted.");throw new Error("Code interrupted.");}';
const LOOP_TYPES = ['ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement'];
const JUMP_TYPES = ['ReturnStatement', 'BreakStatement', 'ContinueStatement', 'ThrowStatement'];
const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

/**
 * Makes generated code stoppable by adding an interrupt check after every statement in a block and inside every loop.
 * Works on the syntax tree, so the checks can't land inside a string or split an if/else.
 * Checks inside a class static block throw instead of returning, since a static block has no function to return from.
 * @param {string} src - a complete script, like the filled in execTemplate.
 * @returns {string} the script with checks added.
 * @throws {SyntaxError} if the script can't be parsed.
 */
export function addInterruptChecks(src) {
    const linter = new Linter();
    const messages = linter.verify(src, { languageOptions: { ecmaVersion: 'latest', sourceType: 'script' } });
    const fatal = messages.find(m => m.fatal);
    if (fatal) throw new SyntaxError(`${fatal.message} (line ${fatal.line})`);

    // inserts at the same position keep the order they are added in, and children are visited before their parents
    const inserts = [];
    const visit = (node, inStaticBlock = false) => {
        if (!node || typeof node.type !== 'string') return;
        const hereStatic = inStaticBlock || node.type === 'StaticBlock';
        const childStatic = node.type === 'StaticBlock' ? true
            : FUNCTION_TYPES.has(node.type) ? false : inStaticBlock;
        for (const key in node) {
            if (key === 'parent' || key === 'loc' || key === 'range') continue;
            const child = node[key];
            if (Array.isArray(child)) child.forEach(c => visit(c, childStatic));
            else if (child && typeof child.type === 'string') visit(child, childStatic);
        }
        if (node.type === 'BlockStatement' || node.type === 'StaticBlock') {
            const check = hereStatic ? INTERRUPT_CHECK_THROWS : INTERRUPT_CHECK;
            for (const statement of node.body) {
                if (!JUMP_TYPES.includes(statement.type))
                    inserts.push({ pos: statement.range[1], text: check });
            }
        }
        else if (node.type === 'SwitchCase') {
            const check = hereStatic ? INTERRUPT_CHECK_THROWS : INTERRUPT_CHECK;
            for (const statement of node.consequent) {
                if (!JUMP_TYPES.includes(statement.type))
                    inserts.push({ pos: statement.range[1], text: check });
            }
        }
        else if (LOOP_TYPES.includes(node.type) && node.body.type !== 'BlockStatement') {
            const check = hereStatic ? INTERRUPT_CHECK_THROWS : INTERRUPT_CHECK;
            inserts.push({ pos: node.body.range[0], text: '{' });
            inserts.push({ pos: node.body.range[1], text: check + '}' });
        }
    };
    visit(linter.getSourceCode().ast);

    inserts.forEach((insert, i) => insert.order = i);
    inserts.sort((a, b) => a.pos - b.pos || a.order - b.order);
    let result = '';
    let last = 0;
    for (const insert of inserts) {
        result += src.slice(last, insert.pos) + insert.text;
        last = insert.pos;
    }
    return result + src.slice(last);
}

export class Coder {
    constructor(agent) {
        this.agent = agent;
        this.file_counter = 0;
        this.fp = '/bots/'+agent.name+'/action-code/';
        this.code_template = '';
        this.code_lint_template = '';
        this.ready = null;
        this.sandbox_bot = null;
        this.sandbox = null;
        this.abandoned_answer = null; // a request for code that was interrupted and has not come back yet
        mkdirSync('.' + this.fp, { recursive: true });
        this.prewarm_promise = this._prewarmEslint();
    }

    async _prewarmEslint() {
        try {
            const eslint = new ESLint();
            await eslint.lintText('let mindcraft_eslint_prewarm = 0;\n');
        } catch (err) {
            console.warn('ESLint pre-warm failed (linting may fail later):', err.message);
        }
    }

    /**
     * Waits for a promise, but no longer than until the action is interrupted. An action that has not stopped 10
     * seconds after an interrupt gets the agent killed, and the model can take much longer than that to write code.
     * @returns what the promise resolved to, or null if the interrupt came first.
     */
    async _untilInterrupted(promise) {
        const pending = Symbol('pending');
        let result = pending;
        while (result === pending && !this.agent.bot.interrupt_code)
            result = await Promise.race([promise, new Promise(resolve => setTimeout(resolve, 200, pending))]);
        return result === pending ? null : result;
    }

    async _loadTemplates() {
        [this.code_template, this.code_lint_template] = await Promise.all([
            readFile(path.join(__dirname, '../../bots/execTemplate.js'), 'utf8'),
            readFile(path.join(__dirname, '../../bots/lintTemplate.js'), 'utf8')
        ]);
    }

    async _ensureReady() {
        if (!this.ready)
            this.ready = this._loadTemplates();
        await this.ready;
    }

    async generateCode(agent_history) {
        await this._ensureReady();
        this.agent.bot.modes.pause('unstuck');
        lockdown();
        let messages = agent_history.getHistory(); 
        messages.push({role: 'system', content: 'Code generation started. Write code in codeblock in your response:'});

        const MAX_ATTEMPTS = 5;
        const MAX_NO_CODE = 3;

        let no_code_failures = 0;
        for (let i=0; i<MAX_ATTEMPTS; i++) {
            if (this.agent.bot.interrupt_code)
                return null;
            const messages_copy = JSON.parse(JSON.stringify(messages));
            // the prompter answers only one request for code at a time, so one that was left behind is waited out
            if (this.abandoned_answer)
                await this._untilInterrupted(this.abandoned_answer);
            if (this.agent.bot.interrupt_code)
                return null;
            const answer = this.agent.prompter.promptCoding(messages_copy);
            let res = await this._untilInterrupted(answer);
            if (this.agent.bot.interrupt_code) {
                // the answer still arrives, and nobody reads it
                const left = answer.catch(() => {}).finally(() => { if (this.abandoned_answer === left) this.abandoned_answer = null; });
                this.abandoned_answer = left;
                return null;
            }
            let contains_code = res.indexOf('```') !== -1;
            if (!contains_code) {
                if (res.indexOf('!newAction') !== -1) {
                    messages.push({
                        role: 'assistant', 
                        content: res.substring(0, res.indexOf('!newAction'))
                    });
                    continue;
                }
                if (no_code_failures >= MAX_NO_CODE) {
                    console.warn("Action failed, agent would not write code.");
                    return 'Action failed, agent would not write code.';
                }
                messages.push({
                    role: 'system', 
                    content: 'Error: no code provided. Write code in codeblock in your response. ``` // example ```'}
                );
                console.warn("No code block generated. Trying again.");
                no_code_failures++;
                continue;
            }
            if (res.indexOf('```') === res.lastIndexOf('```')) {
                console.warn("Code block was never closed, response was likely cut off.");
                messages.push({
                    role: 'system',
                    content: 'Error: your code block was never closed, so your response was probably cut off for being too long. Write shorter code, and do the task in smaller steps if needed.'
                });
                continue;
            }
            let code = res.substring(res.indexOf('```')+3, res.lastIndexOf('```'));
            const result = await this._stageCode(code);
            const lintResult = await this._lintCode(result.src_lint_copy);
            if (lintResult) {
                const message = 'Error: Code lint error:'+'\n'+lintResult+'\nPlease try again.';
                console.warn("Linting error:"+'\n'+lintResult+'\n');
                messages.push({ role: 'assistant', content: res });
                messages.push({ role: 'system', content: message });
                continue;
            }
            let executionModule;
            try {
                executionModule = this._compileCode(result.src);
            } catch (e) {
                console.warn('Generated code could not be compiled: ' + e.toString());
                messages.push({ role: 'assistant', content: res });
                messages.push({ role: 'system', content: `Error: your code could not be compiled: ${e.toString()}\nPlease try again.` });
                continue;
            }

            try {
                console.log('Executing code...');
                await executionModule.main();
                // Code the loop checks stopped returns as finished code does: it was stopped all the same.
                if (this.agent.bot.interrupt_code)
                    return null;

                const code_output = this.agent.actions.getBotOutputSummary();
                const summary = "Agent wrote this code: \n```" + this._sanitizeCode(code) + "```\nCode Output:\n" + code_output;
                return summary;
            } catch (e) {
                if (this.agent.bot.interrupt_code)
                    return null;
                const unwrapped = executionModule.unwrap(e); // an error thrown by a skill comes out of the sandbox wrapped
                console.warn('Generated code threw error: ' + unwrapped.toString());
                console.warn('trying again...');

                const code_output = this.agent.actions.getBotOutputSummary();

                messages.push({ role: 'assistant', content: res });
                messages.push({
                    role: 'system',
                    content: `Code Output:\n${code_output}\nCODE EXECUTION THREW ERROR: ${unwrapped.toString()}\n Please try again:`
                });
            }
        }
        return `Code generation failed after ${MAX_ATTEMPTS} attempts.`;
    }
    
    async _lintCode(code) {
        await this.prewarm_promise;
        let result = '#### CODE ERROR INFO ###\n';
        const codeNoComments = code.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
        const skillRegex = /((?:skills|world)\.(.*?))\(/g;
        const usedSkills = [];
        let match;
        while ((match = skillRegex.exec(codeNoComments)) !== null) {
            usedSkills.push(match[1]);
        }
        const allDocs = await this.agent.prompter.skill_libary.getAllSkillDocs();
        const knownSkills = new Set(allDocs.map(doc => doc.split('\n')[0]));
        const missingSkills = usedSkills.filter(skill => !knownSkills.has(skill));
        if (missingSkills.length > 0) {
            result += 'These functions do not exist:\n';
            result += missingSkills.join('\n');
            console.log(result);
            return result;
        }

        let results;
        try {
            const eslint = new ESLint();
            results = await eslint.lintText(code);
        } catch (err) {
            console.warn('Linter infrastructure error, skipping lint gate:', err.message);
            return null;
        }
        const codeLines = code.split('\n');
        const exceptions = results.map(r => r.messages).flat();

        if (exceptions.length > 0) {
            exceptions.forEach((exc, index) => {
                if (exc.line && exc.column ) {
                    const errorLine = codeLines[exc.line - 1]?.trim() || 'Unable to retrieve error line content';
                    result += `#ERROR ${index + 1}\n`;
                    result += `Message: ${exc.message}\n`;
                    result += `Location: Line ${exc.line}, Column ${exc.column}\n`;
                    result += `Related Code Line: ${errorLine}\n`;
                }
            });
            result += 'The code contains exceptions and cannot continue execution.';
        } else {
            return null;
        }

        return result;
    }

    async _stageCode(code) {
        await this._ensureReady();
        code = this._sanitizeCode(code);
        let src = '';
        code = code.replaceAll('console.log(', 'log(bot,');
        code = code.replaceAll('log("', 'log(bot,"');

        console.log(`Generated code: """${code}"""`);

        // A loop that never awaits would hold the thread past every stop and time limit; each one checks for a stop.
        code = guardLoops(code);
        for (let line of code.split('\n')) {
            src += `    ${line}\n`;
        }
        let src_lint_copy = this.code_lint_template.replace('/* CODE HERE */', src);
        src = this.code_template.replace('/* CODE HERE */', src);

        let filename = this.file_counter + '.js';
        this.file_counter++;
        
        await this._writeFilePromise('.' + this.fp + filename, src);
        return { src, src_lint_copy };
    }

    // only call on code that passed linting, since code with syntax errors will throw
    _compileCode(src) {
        // The environment the agent's code is exposed to is decided in library/sandbox.js. It has only those
        // things, in addition to basic javascript objects like Array, Object, etc.
        // One sandbox for the life of the bot, so objects the code leaves on the bot are its own again next time.
        if (this.sandbox_bot !== this.agent.bot) {
            this.sandbox_bot = this.agent.bot;
            this.sandbox = makeSandbox(this.agent.bot);
        }
        const sandbox = this.sandbox;
        const compartment = makeCompartment(sandbox.endowments);
        const mainFn = compartment.evaluate(addInterruptChecks(src));
        return { main: () => mainFn(sandbox.bot), unwrap: sandbox.unwrap };
    }

    _sanitizeCode(code) {
        code = code.trim();
        const remove_strs = ['Javascript', 'javascript', 'js'];
        for (let r of remove_strs) {
            if (code.startsWith(r)) {
                code = code.slice(r.length);
                return code;
            }
        }
        return code;
    }

    _writeFilePromise(filename, src) {
        return new Promise((resolve, reject) => {
            writeFile(filename, src, (err) => {
                if (err) {
                    reject(err);
                } else {
                    resolve();
                }
            });
        });
    }
}
