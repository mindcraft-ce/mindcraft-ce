import { readFileSync, mkdirSync, writeFileSync} from 'fs';
import { Examples } from '../utils/examples.js';
import { commandExists, containsCommand, getCommandDocs, isCommandHidden } from '../agent/commands/index.js';
import { SkillLibrary } from "../agent/library/skill_library.js";
import { stringifyTurns } from '../utils/text.js';
import { getCommand } from '../agent/commands/index.js';
import settings from '../agent/settings.js';
import { visionSettings } from '../agent/vision/vision_settings.js';
import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { selectAPI, createModel } from './_model_map.js';
import { sendToolRequest, supportsNativeTools, compactBuildingInspections } from './_tool_request.js';
import { getToolDefinitions, needsGeneratedCode } from '../agent/commands/tool_registry.js';
import { responseFormatSchema } from './_response_format.js';
import { narrationInstructions, narrationConfig } from '../agent/narration.js';
import { UsageMeter } from './usage.js';
import { callModel } from './model_call.js';
import { INSTRUCTIONS, SITUATION } from './points.js';
import { run } from '../agent/framework/index.js';
import { layoutPrompt, freshParts, withFresh as appendFresh } from './prompt_layout.js';
import { fetchPerception, pushPosition, isOverworld } from '../agent/topography/service.js';
import { isFailureReply } from './failure_replies.js';
import { selfPrompterOf } from '../agent/self_prompting/points.js';
import { askForUsableReply } from './bad_reply.js';
import { withoutThinking } from './thinking.js';
import { askShorterWhenTooLong } from './too_long.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Every native tool request gets the bot's stats and inventory in its fresh block, whatever its template
// names, and what the agent's modules say of how things stand: a profile with prompts of its own is told too.
const TOOL_STATE = ['$STATS', '$INVENTORY', '$SITUATION'];

// What a request says with no module adding to it: the system prompt as it is written, and nothing of how things stand.
const asWritten = text => text;
const nothingToTell = () => [];

// Messages can carry plain text or structured content blocks. Only text is searched for a code task.
function messageText(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content
        .filter(part => part && part.type === 'text' && typeof part.text === 'string')
        .map(part => part.text).join('\n');
}

// Parse the first string argument of a legacy !newAction(...) call, including prompts with parentheses or
// escaped quotes, and text before/after the command. Returns the first call's prompt, matching executeCommand.
function parseLegacyNewAction(text) {
    const finder = /(^|[^\w])!newAction\b/g;
    let found;
    while ((found = finder.exec(text)) !== null) {
        const nameEnd = found.index + found[0].length;
        let open = nameEnd;
        while (/\s/.test(text[open] ?? '')) open++;
        if (text[open] !== '(') continue;
        let depth = 1, quote = null, escape = false, close = -1;
        for (let i = open + 1; i < text.length; i++) {
            const ch = text[i];
            if (quote) {
                if (escape) escape = false;
                else if (ch === '\\') escape = true;
                else if (ch === quote) quote = null;
                continue;
            }
            if (ch === '"' || ch === "'") { quote = ch; continue; }
            if (ch === '(') depth++;
            else if (ch === ')' && --depth === 0) { close = i; break; }
        }
        if (close < 0) continue;
        let inside = text.substring(open + 1, close).trimStart();
        let prompt;
        if (inside[0] === '"' || inside[0] === "'") {
            const quoteChar = inside[0];
            let value = '', esc = false, end = -1;
            for (let i = 1; i < inside.length; i++) {
                const ch = inside[i];
                if (esc) {
                    value += ({ n: '\n', r: '\r', t: '\t' }[ch] ?? ch);
                    esc = false;
                    continue;
                }
                if (ch === '\\') { esc = true; continue; }
                if (ch === quoteChar) { end = i; break; }
                value += ch;
            }
            if (end < 0) continue;
            prompt = value;
        } else {
            prompt = inside.trim();
        }
        return prompt;
    }
    return null;
}

// Also accept a JSON command block, like the one newer Mindcraft prompts use:
// ```command
// {"name": "newAction", "params": {"prompt": "..."}}
// ```
function parseCommandBlockNewAction(text) {
    for (const match of text.matchAll(/```([^\n`]*)\n([\s\S]*?)```/g)) {
        const label = match[1].trim().toLowerCase();
        if (!['', 'json', 'command'].includes(label)) continue;
        let json;
        try { json = JSON.parse(match[2].trim()); } catch (err) { continue; }
        if (!json || typeof json !== 'object' || Array.isArray(json)) continue;
        const name = json.name ?? json.command ?? json.commandName;
        if (typeof name !== 'string' || name.replace(/^!/, '') !== 'newAction') continue;
        const params = json.params ?? json.parameters ?? json.args ?? json.arguments;
        const prompt = params && !Array.isArray(params) ? params.prompt
            : Array.isArray(params) && typeof params[0] === 'string' ? params[0] : undefined;
        if (typeof prompt === 'string') return prompt;
    }
    return null;
}

function newActionPromptFromMessage(message) {
    const text = messageText(message?.content);
    if (!text) return null;
    const prompt = parseLegacyNewAction(text);
    if (prompt !== null) return prompt;
    return parseCommandBlockNewAction(text);
}

export class Prompter {
    // `usage` is the meter its models are counted by, for a prompter that takes another's place (renew_prompter.js).
    constructor(agent, profile, { usage = null } = {}) {
        this.agent = agent;
        this.profile = profile;
        // The NPC system that acted on this block was removed; say so rather than quietly drop its goals.
        if (profile.npc !== undefined)
            console.warn(`Profile ${profile.name}: the "npc" block is no longer supported and is ignored.`);
        const defaults_dir = path.join(__dirname, '../../profiles/defaults');
        this.use_tools = profile.use_function_calling ?? settings.use_function_calling ?? true;
        this.use_brain = profile.use_brain_agent ?? settings.use_brain_agent ?? false;
        this.profile.use_rp_agent = profile.use_rp_agent ?? settings.use_rp_agent ?? true;
        if (this.use_brain && !this.use_tools) throw new Error('use_brain_agent requires use_function_calling=true');
        const format = profile.prompt_format ?? settings.prompt_format ?? 'auto';
        if (!['auto', 'xml'].includes(format)) throw new Error('prompt_format must be auto or xml');
        const xml = format === 'xml' || (profile.use_xml_prompts ?? settings.use_xml_prompts ?? false);
        narrationConfig(profile);
        const promptType = this.use_tools ? 'tools' : 'commands';
        let default_profile = JSON.parse(readFileSync(path.join(defaults_dir, '_default.json'), 'utf8'));
        const promptOverrides = {};
        if (xml || this.use_tools) {
            for (const key of ['conversing', 'coding', 'saving_memory', 'bot_responder', 'image_analysis'])
                promptOverrides[key] = readFileSync(path.join(defaults_dir, promptType, `${key}.xml`), 'utf8');
        }
        if (this.use_brain) {
            for (const key of ['brain_agent', 'rp_agent', 'task_agent', 'executor_agent', 'code_agent'])
                promptOverrides[key] = readFileSync(path.join(defaults_dir, 'tools', `${key}.xml`), 'utf8');
        }
        Object.assign(default_profile, promptOverrides);
        let base_fp = '';
        if (settings.base_profile.includes('survival')) {
            base_fp = path.join(defaults_dir, 'survival.json');
        } else if (settings.base_profile.includes('assistant')) {
            base_fp = path.join(defaults_dir, 'assistant.json');
        } else if (settings.base_profile.includes('creative')) {
            base_fp = path.join(defaults_dir, 'creative.json');
        } else if (settings.base_profile.includes('god_mode')) {
            base_fp = path.join(defaults_dir, 'god_mode.json');
        }
        let base_profile = JSON.parse(readFileSync(base_fp, 'utf8'));

        Object.assign(base_profile, promptOverrides);

        // first use defaults to fill in missing values in the base profile
        for (let key in default_profile) {
            if (base_profile[key] === undefined)
                base_profile[key] = default_profile[key];
        }
        // then use base profile to fill in missing values in the individual profile
        for (let key in base_profile) {
            if (this.profile[key] === undefined)
                this.profile[key] = base_profile[key];
        }
        // base overrides default, individual overrides base

        this.convo_examples = null;
        this.coding_examples = null;
        this.num_examples = settings.num_examples;
        
        let name = this.profile.name;
        this.cooldown = this.profile.cooldown ? this.profile.cooldown : 0;
        this.last_prompt_time = 0;
        this.awaiting_coding = false;

        // for backwards compatibility, move max_tokens to params
        let max_tokens = null;
        if (this.profile.max_tokens)
            max_tokens = this.profile.max_tokens;

        let chat_model_profile = selectAPI(this.profile.model);
        this.chat_model = createModel(chat_model_profile);
        for (const role of ['brain','task','rp']) {
            const configured = this.profile[`${role}_model`] ?? settings[`${role}_model`];
            this[`${role}_model`] = configured ? createModel(selectAPI(structuredClone(configured))) : this.chat_model;
        }
        this.model_selection = this.profile.model_selection ?? settings.model_selection ?? {enabled:false};
        if (this.model_selection.enabled) {
            if (!Array.isArray(this.model_selection.models) || !this.model_selection.models.length)
                throw new Error('model_selection.models must contain a configured task-model roster');
            const ids = new Set();
            for (const entry of this.model_selection.models) {
                if (!entry || typeof entry.id !== 'string' || !entry.id.trim() || !entry.model || ids.has(entry.id))
                    throw new Error('Task model roster requires unique IDs and a model for every entry');
                ids.add(entry.id);
                if (entry.scores && (typeof entry.scores !== 'object' || Array.isArray(entry.scores) ||
                    Object.values(entry.scores).some(n => !Number.isFinite(n)))) throw new Error(`Invalid scores for task model '${entry.id}'`);
            }
            if (this.model_selection.default_task_model && !this.model_selection.models.some(m => m.id === this.model_selection.default_task_model && m.enabled !== false))
                throw new Error('default_task_model must name an enabled roster entry');
        }
        this.task_models = new Map();
        this.pendingControllers = new Set();
        this.cancelEpoch = 0;
        this.roleEpochs = new Map();
        this.usage = usage ?? new UsageMeter(this.profile.usage_budget ?? settings.usage_budget,
            {file:`./bots/${this.profile.name}/usage.json`, agent});
        for (const model of [this.chat_model,this.brain_model,this.task_model,this.rp_model]) {
            this.usage.instrument(model, this.profile.model_pricing ?? settings.model_pricing);
        }
        if (this.use_tools && !supportsNativeTools(this.chat_model))
            throw new Error(`Provider '${this.chat_model.constructor.prefix}' does not support native tools; select a tool-capable provider or set use_function_calling=false.`);
        if (this.use_brain && [this.brain_model,this.task_model,this.rp_model].some(model => !supportsNativeTools(model)))
            throw new Error('Brain, Task and RP models must support the native tool request interface');

        if (this.profile.code_model) {
            let code_model_profile = selectAPI(this.profile.code_model);
            this.code_model = createModel(code_model_profile);
        }
        else {
            this.code_model = this.chat_model;
        }

        if (this.profile.vision_model) {
            let vision_model_profile = selectAPI(this.profile.vision_model);
            this.vision_model = createModel(vision_model_profile);
        }
        else {
            this.vision_model = this.chat_model;
        }
        this.usage.instrument(this.code_model, this.profile.model_pricing ?? settings.model_pricing);
        this.usage.instrument(this.vision_model, this.profile.model_pricing ?? settings.model_pricing);

        
        let embedding_model_profile = null;
        if (this.profile.embedding) {
            try {
                embedding_model_profile = selectAPI(this.profile.embedding);
            } catch (e) {
                embedding_model_profile = null;
            }
        }
        if (this.profile.embedding === false) {
            this.embedding_model = null;
        }
        else if (embedding_model_profile) {
            this.embedding_model = createModel(embedding_model_profile);
        }
        else {
            this.embedding_model = createModel({api: chat_model_profile.api});
        }

        // One chat line per bot session, whichever Andy model hits the anonymous limit.
        let andyLimitAnnounced = false;
        const announceAndyLimit = (message) => {
            if (andyLimitAnnounced) return true;
            const bot = this.agent?.bot;
            if (!bot || typeof bot.chat !== 'function') return false;
            bot.chat(message);
            andyLimitAnnounced = true;
            return true;
        };
        for (const model of [this.chat_model, this.brain_model, this.task_model, this.rp_model, this.code_model, this.vision_model, this.embedding_model]) {
            if (typeof model?.setRateLimitNotice === 'function') model.setRateLimitNotice(announceAndyLimit);
        }

        this.skill_libary = new SkillLibrary(agent, this.embedding_model);
        mkdirSync(`./bots/${name}`, { recursive: true });
        // One that is to take another's place writes it once it has (src/agent/live_settings.js).
        if (!usage) this.keepProfile();
    }

    /** Writes down the profile in use, for whoever wants to look at it. A disk that takes no more keeps no bot from playing. */
    keepProfile() {
        try { writeFileSync(`./bots/${this.profile.name}/last_profile.json`, JSON.stringify(this.profile, null, 4)); }
        catch (error) { console.warn('Failed to save profile:', error.message); }
    }

    getName() {
        return this.profile.name;
    }

    getInitModes() {
        return this.profile.modes;
    }

    /** The first command an example chat shows that the agent can't use, or null: the example would teach the model to call it. */
    missingCommand(example) {
        for (const turn of example ?? []) {
            const command = turn?.role === 'assistant' && typeof turn.content === 'string' ? containsCommand(turn.content, this.agent) : null;
            if (command && (!commandExists(command, this.agent) || isCommandHidden(this.agent, command) || needsGeneratedCode(command)))
                return command;
        }
        return null;
    }

    async initExamples() {
        try {
            this.convo_examples = new Examples(this.embedding_model, this.num_examples, example => this.missingCommand(example));
            this.coding_examples = new Examples(this.embedding_model, this.num_examples);
            
            // Wait for both examples to load before proceeding
            await Promise.all([
                this.convo_examples.load(this.profile.conversation_examples),
                this.coding_examples.load(this.profile.coding_examples),
                this.skill_libary.initSkillLibrary()
            ]).catch(error => {
                // Preserve error details
                console.error('Failed to initialize examples. Error details:', error);
                console.error('Stack trace:', error.stack);
                throw error;
            });

            console.log('Examples initialized.');
        } catch (error) {
            console.error('Failed to initialize examples:', error);
            console.error('Stack trace:', error.stack);
            throw error; // Re-throw with preserved details
        }
    }

    async replaceStrings(prompt, messages, examples=null, to_summarize=[]) {
        prompt = prompt.replaceAll('$NARRATION_RULES', narrationInstructions(this.profile));
        prompt = prompt.replaceAll('$NAME', this.agent.name);

        if (prompt.includes('$STATS')) {
            let stats = await getCommand('!stats').perform(this.agent) + '\n';
            stats += await getCommand('!entities').perform(this.agent) + '\n';
            stats += await getCommand('!nearbyBlocks').perform(this.agent);
            prompt = prompt.replaceAll('$STATS', stats);
        }
        if (prompt.includes('$INVENTORY')) {
            let inventory = await getCommand('!inventory').perform(this.agent);
            prompt = prompt.replaceAll('$INVENTORY', inventory);
        }
        const topographyEnabled = this.profile?.cartography_enabled ?? settings.cartography_enabled ?? false;
        const perceptionEnabled = topographyEnabled && (this.profile?.topography_perception ?? settings.topography_perception ?? true);
        const topographyDebug = this.profile?.topography_debug ?? settings.topography_debug ?? false;
        if (prompt.includes('$TOPOGRAPHY')) {
            let perception = '';
            if (perceptionEnabled) {
                try {
                    perception = await fetchPerception(this.agent, { enabled: perceptionEnabled, debug: topographyDebug });
                } catch (error) {
                    console.warn('Failed to build topography perception:', error);
                    perception = '';
                }
            }
            prompt = prompt.replaceAll('$TOPOGRAPHY', perception);
            if (perceptionEnabled)
                pushPosition(this.agent, { enabled: perceptionEnabled, debug: topographyDebug });
        }
        if (prompt.includes('$TOPO_GUIDE')) {
            prompt = prompt.replaceAll(
                '$TOPO_GUIDE',
                perceptionEnabled && isOverworld(this.agent)
                    ? 'When a TOPOGRAPHY block is present, prefer it for nearby terrain and water before scanning. North is -Z, south is +Z. For highest/lowest ground or area/direction questions, use its highest ground, highest by direction, and built lines, or !area_composition. !topography is a 1D line profile for bridges and roads, not an area search. For places beyond the TOPOGRAPHY block, or that you saw earlier, use !overview.'
                    : ''
            );
        }
        if (prompt.includes('$ACTION')) {
            prompt = prompt.replaceAll('$ACTION', this.agent.actions.currentActionLabel);
        }
        // With native tools the same definitions already go in the request's tools field. Pasting them here
        // as well sent the whole list twice (about 7,000 tokens a call) and made the system prompt change
        // whenever the tool set did. The help tool still prints the full list on request.
        if (prompt.includes('$COMMAND_DOCS'))
            prompt = prompt.replaceAll('$COMMAND_DOCS', this.use_tools
                ? 'Every available tool is given to you through the native function interface.'
                : getCommandDocs(this.agent));
        if (prompt.includes('$CODE_DOCS')) {
            const recent = Array.isArray(messages) ? messages.slice().reverse() : [];
            const code_task_content = recent
                .filter(msg => msg && msg.role !== 'system')
                .map(newActionPromptFromMessage)
                .find(text => text !== null && text !== undefined) ?? '';

            prompt = prompt.replaceAll(
                '$CODE_DOCS',
                await this.skill_libary.getRelevantSkillDocs(code_task_content, settings.relevant_docs_count)
            );
        }
        if (prompt.includes('$EXAMPLES') && examples !== null)
            prompt = prompt.replaceAll('$EXAMPLES', await examples.createExampleMessage(messages));
        if (prompt.includes('$MAX_MEMORY_CHARS'))
            prompt = prompt.replaceAll('$MAX_MEMORY_CHARS', this.agent.history.max_memory_chars ?? settings.max_memory_chars ?? 4000);
        if (prompt.includes('$MEMORY'))
            prompt = prompt.replaceAll('$MEMORY', this.agent.history.memory);
        if (prompt.includes('$TO_SUMMARIZE'))
            prompt = prompt.replaceAll('$TO_SUMMARIZE', stringifyTurns(to_summarize));
        if (prompt.includes('$CONVO'))
            prompt = prompt.replaceAll('$CONVO', 'Recent conversation:\n' + stringifyTurns(messages));
        if (prompt.includes('$SELF_PROMPT')) {
            // if active or paused, show the current goal
            let self_prompt = !selfPrompterOf(this.agent).isStopped() ? `YOUR CURRENT ASSIGNED GOAL: "${selfPrompterOf(this.agent).prompt}"\n` : '';
            prompt = prompt.replaceAll('$SELF_PROMPT', self_prompt);
        }
        // check if there are any remaining placeholders with syntax $<word>
        let remaining = prompt.match(/\$[A-Z_]+/g);
        if (remaining !== null) {
            console.warn('Unknown prompt placeholders:', remaining.join(', '));
        }
        return prompt;
    }

    // Lays out a request from a template (prompt_layout.js): the system prompt, filled in, and the parts it
    // sends in the fresh block after the conversation. `keep` leaves changing parts in the system prompt.
    // `role` is who asks, so that a module can add to one role's instructions and leave another's (INSTRUCTIONS).
    async layoutRequest(template, messages, examples = null, { keep = [], role = 'conversation' } = {}) {
        const { system, fresh } = layoutPrompt(template, { keep });
        const filled = await this.replaceStrings(system, messages, examples);
        return { system: run(this.agent, INSTRUCTIONS, asWritten, filled, role), fresh };
    }

    // The messages with the fresh block of `parts` after them, filled in now. The bot's state is read only once
    // it is in the world. `role` is who asks, for what the modules tell each role of how things stand (SITUATION).
    withFresh(messages, parts, examples = null, role = 'conversation') {
        const inWorld = Boolean(this.agent.bot?.entity?.position && this.agent.bot?.inventory);
        const fill = async part => part === '$SITUATION'
            ? run(this.agent, SITUATION, nothingToTell, role).join('\n')
            : await this.replaceStrings(part, messages, examples);
        return appendFresh(messages, parts, fill, { inWorld });
    }

    async checkCooldown() {
        let elapsed = Date.now() - this.last_prompt_time;
        if (elapsed < this.cooldown && this.cooldown > 0) {
            await new Promise(r => setTimeout(r, this.cooldown - elapsed));
        }
        this.last_prompt_time = Date.now();
    }

    // Only experimental callers use the structured contract. Text/vision/memory callers
    // retain develop's string return value and provider behavior.
    async handleRequest(source, messages = [], tools = [], response_format = null) {
        const templates = { brain: 'brain_agent', rp: 'rp_agent', conversation: 'conversing' };
        const key = templates[source];
        if (!key) throw new Error(`Unknown request source: ${source}`);
        const examples = this.use_tools ? {createExampleMessage: () => Promise.resolve('Use the native function interface, not inline !commands.')} : this.convo_examples;
        const model = source === 'brain' ? this.brain_model : source === 'rp' ? this.rp_model : this.chat_model;
        // The tool path's examples line is the same every turn, so it stays in the system prompt.
        const layout = await this.layoutRequest(this.profile[key], messages, examples, { keep: this.use_tools ? ['$EXAMPLES'] : [], role: source });
        let prompt = layout.system;
        if (source === 'brain') {
            const taskTools = getToolDefinitions(this.agent);
            prompt += '\nExact Task tool names available for grants (omit tools to grant the normal set): ' + taskTools.map(t => t.function.name).join(', ');
            if (taskTools.some(t => ['observePosition','observeFrom','observePlayer'].includes(t.function.name))) {
                const visualNames = new Set(['observePosition','observeFrom','observePlayer']);
                prompt += '\nAvailable Task vision tool descriptions: ' + JSON.stringify(taskTools.filter(t => visualNames.has(t.function.name)).map(t => ({name:t.function.name,description:t.function.description})));
            }
        }
        if (source === 'brain' && this.model_selection.enabled) prompt += '\nTask model choices: ' + JSON.stringify(
            (this.model_selection.models || []).filter(m => m.enabled !== false).map(m => ({id:m.id,notes:m.notes,scores:m.scores})));
        return await this.requestTools(messages, prompt, tools, response_format, model, source, { fresh: layout.fresh, examples });
    }

    selectTaskModel(id) {
        const selection = this.model_selection;
        if (!selection.enabled || !id) return this.task_model;
        const entry = selection.models?.find(m => m.id === id && m.enabled !== false);
        if (!entry) throw new Error(`Unknown or disabled task model '${id}'`);
        if (!this.task_models.has(id)) {
            const model = createModel(selectAPI(structuredClone(entry.model)));
            if (!supportsNativeTools(model)) throw new Error(`Task model '${id}' does not support native tools`);
            this.task_models.set(id, this.usage.instrument(model, entry.pricing));
        }
        return this.task_models.get(id);
    }

    // Answers the reply's text, its tool calls, and what the model thought first when its provider wants that back
    // with the turn (toolCallMessage).
    // `fresh`: the parts of the prompt's template it sends in the fresh block (layoutRequest), with those every tool
    // request gets (TOOL_STATE); `examples` fills them in.
    // A model that was offered tools and gives a reply that can't be used is told so and asked again (bad_reply.js).
    async requestTools(messages, prompt, tools = [], response_format = null, model = this.chat_model, role = 'task',
        { fresh = [], examples = null } = {}) {
        const epoch = this.cancelEpoch, roleEpoch = this.roleEpochs.get(role) || 0;
        const cancelled = () => epoch !== this.cancelEpoch || roleEpoch !== (this.roleEpochs.get(role) || 0);
        const send = corrections => this.sendToolRequest(corrections.length ? [...messages, ...corrections] : messages,
            prompt, tools, response_format, model, role, { fresh, examples, cancelled });
        return tools.length ? await askForUsableReply(send, cancelled) : await send([]);
    }

    // One native tool request, sent once.
    async sendToolRequest(messages, prompt, tools, response_format, model, role, { fresh, examples, cancelled }) {
        await this.checkCooldown();
        const requestMessages = await this.withFresh(messages, freshParts(fresh, TOOL_STATE), examples, role);
        if (cancelled()) throw new Error('Request cancelled');
        const seconds = this.profile.request_timeout_seconds ?? settings.request_timeout_seconds ?? 120;
        if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('request_timeout_seconds must be positive');
        const controller = new AbortController();
        controller.role = role;
        this.pendingControllers.add(controller);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(seconds * 1000)]);
        let abort;
        let text, calls, reasoning;
        const vision = visionSettings(this.profile, settings);
        // The fresh block (none, or one turn) goes with a conversation that is made shorter too.
        const freshTurns = requestMessages.slice(messages.length);
        // Kept for the MindServer page, which shows the last conversation request's prompt. Brain/Task/RP
        // requests must not overwrite it.
        if (role === 'conversation') this.last_system_prompt = prompt;
        try {
            const request = { role, kind: 'tools', model, system: prompt, tools, messages };
            [text, calls, reasoning] = await callModel(this.agent, request, () => this.usage.run(role, () => Promise.race([
                askShorterWhenTooLong(messages, turns => sendToolRequest(model, [...turns, ...freshTurns], prompt, tools, response_format,
                    {signal, role, nativeVision:vision.nativeVision, buildingTools:vision.buildingTools, maxContextImages:vision.maxContextImages, maxContextBuildingInspections:vision.maxContextBuildingInspections})),
                new Promise((_, reject) => {
                    abort = () => reject(signal.reason);
                    signal.addEventListener('abort', abort, {once:true});
                    if (signal.aborted) abort();
                }),
            ])));
        } finally {
            signal.removeEventListener('abort', abort);
            this.pendingControllers.delete(controller);
        }
        // The compacted, cloned conversation is only needed when prompts are logged;
        // building it eagerly would clone and reprocess the whole history on every
        // request even when logging is off (the default).
        const loggedMessages = settings.log_all_prompts
            ? (vision.buildingTools ? compactBuildingInspections(structuredClone(messages), 0, {summaries:true}) : messages)
            : messages;
        await this._saveLog(prompt, loggedMessages, JSON.stringify({ text, calls }), 'tools');
        const answer = withoutThinking(text);
        return reasoning == null ? [answer, calls] : [answer, calls, reasoning];
    }

    async promptTools(messages, tools) {
        return await this.handleRequest('conversation', messages, tools);
    }

    cancelPending(role = null) {
        if (role) this.roleEpochs.set(role, (this.roleEpochs.get(role) || 0) + 1);
        else this.cancelEpoch++;
        for (const controller of this.pendingControllers) {
            if (role && controller.role !== role) continue;
            controller.abort(new Error('Request cancelled'));
            this.pendingControllers.delete(controller);
        }
    }

    async requestVision(messages, systemMessage, imageBuffer, role = 'task') {
        const epoch = this.cancelEpoch, roleEpoch = this.roleEpochs.get(role) || 0;
        const seconds = this.profile.request_timeout_seconds ?? settings.request_timeout_seconds ?? 120;
        if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('request_timeout_seconds must be positive');
        const controller = new AbortController();
        controller.role = role;
        this.pendingControllers.add(controller);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(seconds * 1000)]);
        let abort;
        const request = Promise.resolve().then(() => this.usage.run(role, () => {
            signal.throwIfAborted();
            return this.vision_model.sendVisionRequest(messages, systemMessage, imageBuffer, signal);
        }));
        request.catch(() => {});
        let result;
        try {
            result = await Promise.race([
                request,
                new Promise((_, reject) => {
                    abort = () => reject(signal.reason || new Error('Request cancelled'));
                    signal.addEventListener('abort', abort, {once:true});
                    if (signal.aborted) abort();
                }),
            ]);
        } finally {
            signal.removeEventListener('abort', abort);
            this.pendingControllers.delete(controller);
        }
        if (epoch !== this.cancelEpoch || roleEpoch !== (this.roleEpochs.get(role) || 0))
            throw new Error('Request cancelled');
        // A provider answers a failed request with a failure reply, which describes no picture.
        if (isFailureReply(result)) throw new Error(result);
        return withoutThinking(result);
    }

    // A newer prompt supersedes an older one still being generated, and the older reply is dropped, so
    // that the bot answers bots and itself with what is current. A reply to a player is always kept: the
    // player is waiting for it.
    async promptConvo(messages, from_player = false) {
        this.most_recent_msg_time = Date.now();
        let current_msg_time = this.most_recent_msg_time;
        const superseded = () => !from_player && current_msg_time !== this.most_recent_msg_time;

        for (let i = 0; i < 3; i++) { // try 3 times to avoid hallucinations
            await this.checkCooldown();
            if (superseded()) {
                return '';
            }

            const { system, fresh } = await this.layoutRequest(this.profile.conversing, messages, this.convo_examples);
            const request = await this.withFresh(messages, fresh, this.convo_examples);
            let generation;

            try {
                this.last_system_prompt = system; // kept for the MindServer page, which shows it as it was sent
                generation = await this.usage.run('conversation', () => this.chat_model.sendRequest(request, system));
                if (typeof generation !== 'string') {
                    console.error('Error: Generated response is not a string', generation);
                    throw new Error('Generated response is not a string');
                }
                console.log("Generated response:", generation);
                await this._saveLog(system, request, generation, 'conversation');
                generation = withoutThinking(generation);

            } catch (error) {
                console.error('Error during message generation or file writing:', error);
                continue;
            }

            // Check for hallucination or invalid output
            if (generation?.includes('(FROM OTHER BOT)')) {
                console.warn('LLM hallucinated message as another bot. Trying again...');
                continue;
            }

            if (superseded()) {
                console.warn(`${this.agent.name} received new message while generating, discarding old response.`);
                return '';
            }

            return generation;
        }

        return '';
    }

    async promptCoding(messages) {
        if (this.awaiting_coding) {
            console.warn('Already awaiting coding response, returning no response.');
            return '```//no response```';
        }
        this.awaiting_coding = true;
        await this.checkCooldown();
        let system, request, resp;
        try {
            const layout = await this.layoutRequest(this.profile.coding, messages, this.coding_examples, { role: 'coding' });
            system = layout.system;
            request = await this.withFresh(messages, layout.fresh, this.coding_examples, 'coding');
            resp = await this.usage.run('coding', () => this.code_model.sendRequest(request, system));
        }
        finally { this.awaiting_coding = false; }
        await this._saveLog(system, request, resp, 'coding');
        return withoutThinking(resp);
    }

    async promptMemSaving(to_summarize) {
        await this.checkCooldown();
        let prompt = this.profile.saving_memory;
        prompt = await this.replaceStrings(prompt, null, null, to_summarize);
        let resp = await this.usage.run('summary', () => this.chat_model.sendRequest([], prompt));
        await this._saveLog(prompt, to_summarize, resp, 'memSaving');
        // A provider answers a failed request with a failure reply, which is no summary: the caller keeps the
        // turns and tries again later.
        if (isFailureReply(resp)) throw new Error(`Memory summary request failed: ${resp}`);
        return withoutThinking(resp);
    }

    async promptShouldRespondToBot(new_message) {
        await this.checkCooldown();
        let prompt = this.profile.bot_responder;
        let messages = this.agent.history.getHistory();
        messages.push({role: 'user', content: new_message});
        prompt = await this.replaceStrings(prompt, null, null, messages);
        let res = await this.usage.run('classifier', () => this.chat_model.sendRequest([], prompt));
        return withoutThinking(res).trim().toLowerCase() === 'respond';
    }

    async promptVision(messages, imageBuffer) {
        await this.checkCooldown();
        let prompt = this.profile.image_analysis;
        prompt = await this.replaceStrings(prompt, messages);
        const description = await this.usage.run('vision', () => this.vision_model.sendVisionRequest(messages, prompt, imageBuffer));
        if (isFailureReply(description)) throw new Error(description);
        return withoutThinking(description);
    }

    async _saveLog(prompt, messages, generation, tag) {
        if (!settings.log_all_prompts)
            return;
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const logEntry = `[${timestamp}] \nPrompt:\n${prompt}\n\nConversation:\n${JSON.stringify(messages, null, 2)}\n\nResponse:\n${generation}\n\n`;
        const logFile = `${tag}_${timestamp}.txt`;
        await this._saveToFile(logFile, logEntry);
    }

    async _saveToFile(logFile, logEntry) {
        const logDir = path.join(__dirname, `../../bots/${this.agent.name}/logs`);

        await fs.mkdir(logDir, { recursive: true });

        logFile = path.join(logDir, logFile);
        await fs.appendFile(logFile, String(logEntry), 'utf-8');
    }
}
