import { readFileSync } from 'fs';
import { codeAgentResponseFormat } from './responseFormat.js';
import settings from '../settings.js';
import { createLogger } from '../../utils/logger.js';
import { guardLoops } from '../loop_guard.js';
import { codeRunnerFor, hostError } from '../coder.js';
import BaseTool from '../commands/base_tool.js';
import CommandProperty from '../commands/property.js';
import { instructionsFor } from '../../models/points.js';

const log = createLogger('CodeAgent');

const augmentRegistries = new WeakMap();

/**
 * A generated augment: a tool whose body is model-written code. Each call runs that code in the agent's code
 * sandbox, like !newAction's, as an action with the code time limit. The code gets bot, args (the call's
 * arguments by name, which are plain values) and the sandbox's skills, world, Vec3 and log.
 */
export class AugmentTool extends BaseTool {
    constructor(name, description, parameters, source, timeout) {
        super(name, description, parameters.map(p => new CommandProperty(p.name, p.description, p.type, !!p.required)));
        this.source = source;
        this.timeout = timeout;
    }

    async execute(agent, ...values) {
        const compiled = codeRunnerFor(agent).compile(this.source);
        const actionFn = async () => {
            try {
                await compiled.main(...values);
            } catch (error) {
                throw hostError(compiled, error);
            }
        };
        const code_return = await agent.actions.runAction(`action:${this.name}`, actionFn, { timeout: this.timeout });
        return code_return.message;
    }
}

export function getAugment(name, agent) {
    return getAugmentRegistry(agent).get(name);
}

export function getAugmentRegistry(agent) {
    if (!agent) return new Map();
    if (!augmentRegistries.has(agent)) augmentRegistries.set(agent, new Map());
    return augmentRegistries.get(agent);
}

export function listAugments(agent) {
    return Array.from(getAugmentRegistry(agent).values()).map(({name, description, parameters}) => ({name, description, parameters}));
}

export function validateAugmentSpec(spec) {
    const identifier = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;
    if (!identifier.test(spec.augment_name) || !Array.isArray(spec.parameters) || typeof spec.description !== 'string')
        throw new Error('Invalid augment specification');
    const names = new Set();
    for (const p of spec.parameters) {
        if (!identifier.test(p.name) || names.has(p.name) || ['agent', 'bot', 'args', 'log', 'skills', 'world', 'Vec3', 'actionFn', 'code_return'].includes(p.name)
            || !['string', 'number', 'integer', 'boolean'].includes(p.type) || typeof p.description !== 'string')
            throw new Error('Invalid augment parameter');
        names.add(p.name);
    }
    // Parse identifiers to reject reserved words before writing executable source.
    new Function(...names, '');
}

let codeAgentPromptTemplate = '';
try {
    codeAgentPromptTemplate = readFileSync(new URL('../../../profiles/defaults/tools/code_agent.xml', import.meta.url), 'utf8');
} catch (e) {
    log.warn('Could not load code_agent.xml:', e.message);
}

/**
 * Whether a generation ended because it was cancelled (the action was aborted, or a newer command took over). Such
 * a request is over, so it is not made again. One that took too long also reads "aborted due to timeout", and is a
 * failed attempt like any other.
 */
export function isCancelled(error) {
    return Boolean(error && error.name !== 'TimeoutError' && (
        error.name === 'AbortError' ||
        error.code === 'ABORT_ERR' ||
        error.code === 'cancelled' ||
        /request cancelled|operation cancelled|aborted/i.test(error.message || '')
    ));
}

/** A request for code, with what went wrong with the attempt before it, when there was one. */
export function withLastError(request, lastError) {
    return lastError ? `${request}\n\nPREVIOUS ATTEMPT FAILED:\n${lastError}\nPlease fix and try again.` : request;
}

export class CodeAgent {
    constructor(agent) {
        this.agent = agent;
        this.maxAttempts = 3;
        // What was wrong with the last attempt: told to the model at the next one, and to whoever asked for the tool.
        this.lastError = null;
    }

    async generateAugment(spec) {
        if (!settings.allow_insecure_coding) throw new Error('Code generation is disabled');
        validateAugmentSpec(spec);
        const { augment_name, description, parameters, task_context } = spec;
        log.info(`Generating augment: ${augment_name}`);
        this.lastError = null;

        for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
            if (this.agent.bot.interrupt_code) {
                log.info('Interrupted.');
                return null;
            }

            log.info(`Attempt ${attempt}/${this.maxAttempts}`);

            let response;
            try {
                const messages = await this._buildMessages(spec, this.lastError);
                const model = this.agent.prompter.code_model || this.agent.prompter.chat_model;
                const [generation] = await this.agent.prompter.requestTools(
                    messages.slice(1), messages[0].content, [], codeAgentResponseFormat, model, 'coding'
                );
                response = this._parseResponse(generation);
            } catch (error) {
                if (isCancelled(error)) {
                    log.info('Generation cancelled.');
                    return null;
                }
                log.error(`LLM call failed (attempt ${attempt}):`, error.message);
                this.lastError = `LLM call failed: ${error.message}`;
                continue;
            }

            if (!response?.is_complete || !response.function_body) {
                log.warn(`Incomplete response: ${response?.error_analysis || 'unknown'}`);
                this.lastError = response?.error_analysis || 'Code generation incomplete';
                continue;
            }

            // A loop that never awaits would hold the thread past every stop and time limit; each one checks for a stop.
            const functionBody = guardLoops(response.function_body);
            const source = this._buildAugmentSource(parameters, functionBody);

            try {
                const tool = this._register(augment_name, description, parameters, source);
                log.info(`Generated augment: ${augment_name}`);
                return tool;
            } catch (error) {
                log.error(`Registering failed (attempt ${attempt}):`, error.message);
                this.lastError = `The code does not run: ${error.message}`;
                continue;
            }
        }

        log.error(`Failed to generate ${augment_name} after ${this.maxAttempts} attempts.`);
        return null;
    }

    async _buildMessages(spec, lastError = null) {
        const { augment_name, description, parameters, task_context } = spec;

        let systemPrompt = this.agent.prompter?.profile?.code_agent || codeAgentPromptTemplate;

        if (systemPrompt.includes('$CODE_DOCS') && this.agent.prompter?.skill_libary) {
            const codeDocs = await this.agent.prompter.skill_libary.getRelevantSkillDocs(
                task_context, settings.relevant_docs_count
            );
            systemPrompt = systemPrompt.replace('$CODE_DOCS', codeDocs);
        }

        const paramDescriptions = parameters.map(p =>
            `  - ${p.name} (${p.type})${p.required ? ' [required]' : ''}: ${p.description}`
        ).join('\n');

        const userContent = `Generate an augment tool function body for:\n\n` +
            `Name: ${augment_name}\nDescription: ${description}\n` +
            `Parameters:\n${paramDescriptions}\n\nTask context: ${task_context}`;

        return [
            { role: 'system', content: instructionsFor(this.agent, systemPrompt, 'coding') },
            { role: 'user', content: withLastError(userContent, lastError) }
        ];
    }

    // The code the runner compiles: the parameters come in as plain values, and args is built from them.
    // The function body is wrapped in a function of its own so its declarations can't clash with these.
    _buildAugmentSource(parameters, functionBody) {
        const names = parameters.map(p => p.name).join(', ');
        return `(async (bot${names ? ', ' + names : ''}) => {
const args = Object.freeze({ ${names} });
return await (async () => {
${functionBody}
})();
})`;
    }

    _register(name, description, parameters, source) {
        // Compiled here as well as on each call, so code that does not parse is a failed attempt, not a tool.
        codeRunnerFor(this.agent).compile(source);
        const tool = new AugmentTool(name, description, parameters, source, settings.code_timeout_mins);
        getAugmentRegistry(this.agent).set(tool.name, tool);
        log.info(`Registered augment: ${tool.name}`);
        return tool;
    }

    _parseResponse(response) {
        let clean = response.trim();
        if (clean.startsWith('```json')) clean = clean.slice(7);
        else if (clean.startsWith('```')) clean = clean.slice(3);
        if (clean.endsWith('```')) clean = clean.slice(0, -3);
        return JSON.parse(clean.trim());
    }
}
