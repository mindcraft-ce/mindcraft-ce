import { executorCodeAgentResponseFormat } from './responseFormat.js';
import { listAugments } from './code.js';
import { createLogger } from '../../utils/logger.js';
import settings from '../settings.js';
import { visionSettings } from '../vision/vision_settings.js';
import { guardLoops } from '../loop_guard.js';
import { codeRunnerFor, hostError } from '../coder.js';

const log = createLogger('ExecutorAgent');

// A generation that was cancelled (the action was aborted, or a newer command took over)
// is terminal for this request: retrying it only burns the remaining attempts on a call
// that is already dead. Recognise the cancellation shapes the prompter can reject with.
function isCancelled(error) {
    return Boolean(error && (
        error.name === 'AbortError' ||
        error.code === 'ABORT_ERR' ||
        error.code === 'cancelled' ||
        /request cancelled|operation cancelled|aborted/i.test(error.message || '')
    ));
}

export class ExecutorCodeAgent {
    constructor(agent) {
        this.agent = agent;
        this.maxAttempts = 3;
    }

    async executeTask(task, context) {
        if (!settings.allow_insecure_coding) throw new Error('Code execution is disabled');
        log.info(`Task: ${task}`);

        let lastError = null;

        for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
            if (this.agent.bot.interrupt_code) {
                log.info('Interrupted.');
                return 'Code execution interrupted.';
            }

            log.info(`Attempt ${attempt}/${this.maxAttempts}`);

            let response;
            try {
                const messages = await this._buildMessages(task, context, lastError);
                const model = this.agent.prompter.code_model || this.agent.prompter.chat_model;
                const [generation] = await this.agent.prompter.requestTools(
                    messages.slice(1), messages[0].content, [], executorCodeAgentResponseFormat, model
                );
                response = this._parseResponse(generation);
            } catch (error) {
                if (this.agent.bot.interrupt_code || isCancelled(error)) {
                    log.info('Code generation interrupted; not retrying.');
                    return 'Code execution interrupted.';
                }
                log.error(`LLM call failed (attempt ${attempt}):`, error.message);
                lastError = `LLM call failed: ${error.message}`;
                continue;
            }

            if (!response?.is_complete || !response.function_body) {
                log.warn(`Incomplete response: ${response?.error_analysis || 'unknown'}`);
                lastError = response?.error_analysis || 'Code generation incomplete';
                continue;
            }

            try {
                const result = await this._executeCode(response.function_body);
                if (visionSettings(this.agent.prompter.profile, settings).buildingTools && result?.status && !['ok', 'partial'].includes(result.status)) {
                    log.warn('Execution stopped:', result.text);
                    return result;
                }
                log.info('Execution succeeded.');
                return result || 'Code executed successfully.';
            } catch (error) {
                log.error(`Execution failed (attempt ${attempt}):`, error.message);
                lastError = `Execution error: ${error.message}`;
                continue;
            }
        }

        log.error(`Failed after ${this.maxAttempts} attempts.`);
        return `Code execution failed after ${this.maxAttempts} attempts. Last error: ${lastError}`;
    }

    async _buildMessages(task, context, lastError) {
        let systemPrompt = this.agent.prompter?.profile?.executor_agent || '';

        if (systemPrompt.includes('$CODE_DOCS') && this.agent.prompter?.skill_libary) {
            const codeDocs = await this.agent.prompter.skill_libary.getRelevantSkillDocs(
                task, settings.relevant_docs_count
            );
            systemPrompt = systemPrompt.replace('$CODE_DOCS', codeDocs);
        }

        if (systemPrompt.includes('$AUGMENT_DOCS')) {
            const augments = listAugments(this.agent);
            const augmentDocs = augments.length > 0
                ? augments.map(a => `- ${a.name}: ${a.description}`).join('\n')
                : 'No augments registered yet.';
            systemPrompt = systemPrompt.replace('$AUGMENT_DOCS', augmentDocs);
        }

        let userContent = `Execute this task:\n${task}`;
        if (context)
            userContent += `\n\nContext: ${context}`;
        if (lastError)
            userContent += `\n\nPREVIOUS ATTEMPT FAILED:\n${lastError}\nPlease fix and try again.`;

        return [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userContent }
        ];
    }

    async _executeCode(functionBody) {
        if (!settings.allow_insecure_coding) throw new Error('Code execution is disabled');
        // A loop that never awaits would hold the thread past every stop and time limit; each one checks for a stop.
        functionBody = guardLoops(functionBody);
        const agent = this.agent;

        // It runs in the agent's code sandbox, like !newAction's code, with skills, world, Vec3 and log. Of the
        // agent it gets its name and its bot, as `agent`; the function body is wrapped in a function of its own
        // so its declarations can't clash with these.
        const compiled = codeRunnerFor(agent).compile(`(async (bot, agent_name) => {
const agent = Object.freeze({ name: agent_name, bot });
return await (async () => {
${functionBody}
})();
})`);

        let result;
        const actionFn = async () => {
            let value;
            try {
                value = await compiled.main(agent.name);
            } catch (error) {
                throw hostError(compiled, error);
            }
            // The answer is text: a plain value as text. An object the code made is not read; without an answer
            // the action's own message is used.
            const plain = value !== undefined && value !== null && typeof value !== 'object' && typeof value !== 'function';
            result = plain ? String(value) : undefined;
        };

        const code_return = await agent.actions.runAction(
            'action:executeCode', actionFn,
            { timeout: settings.code_timeout_mins }
        );

        // The action manager captures exceptions and returns a structured
        // failure. Preserve it instead of reporting the error text as success.
        // Do not retry here: the code may already have changed the world.
        if (visionSettings(this.agent.prompter.profile, settings).buildingTools && code_return.status && !['ok', 'partial'].includes(code_return.status))
            return code_return;
        if (code_return.interrupted && !code_return.timedout)
            return 'Code execution was interrupted.';

        return result || code_return.message || 'Code executed.';
    }

    _parseResponse(response) {
        let clean = response.trim();
        if (clean.startsWith('```json')) clean = clean.slice(7);
        else if (clean.startsWith('```')) clean = clean.slice(3);
        if (clean.endsWith('```')) clean = clean.slice(0, -3);
        try {
            return JSON.parse(clean.trim());
        } catch {
            return null;
        }
    }
}
