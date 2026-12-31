// Native tool calls share develop's commands, validation rules and action manager.
import { getCommands, isAction, isCommandHidden, commandUnavailableMessage } from './index.js';
import { getBlockId, getItemId, normalizeMinecraftName, matchingNameHint } from '../../utils/mcdata.js';
import settings from '../settings.js';
import PlaceBlockAt from './tools/placeBlockAt.js';
import ExecuteCode from './tools/executeCode.js';
import GenerateAugment from './tools/generateAugment.js';
import SearchSkills from './tools/searchSkills.js';
import { getAugmentRegistry } from '../agents/code.js';
import { visionTools } from './tools/native_vision.js';
import { inspectBlock, inspectBlocks, inspectBuilding } from './tools/block_state.js';
import StatefulPlaceBlockAt from './tools/stateful_place_block.js';
import WalkToCoordinates from './tools/walk_to_coordinates.js';
import { visionSettings } from '../vision/vision_settings.js';
import { visionOf } from '../vision/points.js';

const extras = [new PlaceBlockAt(), new ExecuteCode(), new GenerateAugment(), new SearchSkills()];
const buildingExtras = [new StatefulPlaceBlockAt(), new WalkToCoordinates(), inspectBlock, inspectBlocks, inspectBuilding, ...extras.slice(1)];
const codeTools = new Set(['newAction', 'executeCode', 'generateAugment']);
const unblockable = new Set(['stop', 'stats', 'inventory', 'goal']);
const types = { int: 'integer', float: 'number', BlockName: 'string', ItemName: 'string', BlockOrItemName: 'string' };

/** Whether a command only answers that it is disabled: it runs code the model writes, and `allow_insecure_coding` is off. */
export const needsGeneratedCode = name => codeTools.has(name.replace(/^!/, '')) && !settings.allow_insecure_coding;

function enabled(agent, name) {
    if (needsGeneratedCode(name)) return false;
    if (['observeFrom','walkToCoordinates'].includes(name) && (agent?.blocked_actions || settings.blocked_actions || []).some(blocked => blocked.replace(/^!/, '') === 'goToCoordinates')) return false;
    return unblockable.has(name) || !(agent?.blocked_actions || settings.blocked_actions || [])
        .some(blocked => blocked.replace(/^!/, '') === name);
}

function availableTools(agent) {
    const tools = new Map();
    const {nativeVision, buildingTools} = visionSettings(agent?.prompter?.profile, settings);
    const selectedExtras = buildingTools ? buildingExtras : extras;
    for (const command of getCommands(agent)) {
        const name = command.name.slice(1);
        // Native observation replaces the legacy look tools only while its camera works.
        const nativeCamera = nativeVision && !visionOf(agent)?.cameraError;
        if ((nativeCamera && ['lookAtPlayer','lookAtPosition'].includes(name)) || !enabled(agent, name) || isCommandHidden(agent, name)) continue;
        const properties = Object.fromEntries(Object.entries(command.params || {}).map(([key, param]) => [key, {
            type: types[param.type] || param.type, description: param.description,
        }]));
        const description = buildingTools && name === 'goToCoordinates'
            ? `${command.description} In cheat mode this may teleport; otherwise navigation may dig or place blocks. For a non-destructive walking test use walkToCoordinates.`
            : command.description;
        tools.set(name, {
            name, description, is_action: isAction(command.name, agent),
            parameters: { type: 'object', properties, required: Object.keys(properties).filter(key => !command.params[key].optional), additionalProperties: false },
            command,
            execute: (...args) => (command.perform.structured || command.perform)(...args),
        });
    }
    for (const tool of [...selectedExtras, ...(nativeVision ? visionTools : []), ...getAugmentRegistry(agent).values()]) {
        if (!enabled(agent, tool.name) || tools.has(tool.name)) continue;
        if (!selectedExtras.includes(tool) && !visionTools.includes(tool) && !settings.allow_insecure_coding) continue;
        const properties = Object.fromEntries(tool.parameters.map(param => [param.name, {
            type: param.type, description: param.description, ...((nativeVision || buildingTools) ? (param.schema || {}) : {}),
        }]));
        tools.set(tool.name, {
            name: tool.name, description: tool.description, is_action: tool.is_action,
            parameters: { type: 'object', properties, required: tool.parameters.filter(p => p.is_required).map(p => p.name), additionalProperties: false },
            execute: (...args) => tool.execute(...args),
        });
    }
    return tools;
}

export function getToolDefinitions(agent) {
    return [...availableTools(agent).values()].map(({ name, description, parameters }) => ({
        type: 'function', function: { name, description, parameters },
    }));
}

export function getToolDocs(agent) {
    return JSON.stringify(getToolDefinitions(agent), null, 2);
}

export function isToolAction(agent, name) {
    return availableTools(agent).get(name.replace(/^!/, ''))?.is_action || false;
}

// The values a number may have, for the model that gave another: "at least 1 and under 512", "1 or more".
function rangeInWords(min, max, interval) {
    const known = limit => Math.abs(limit) < Number.MAX_SAFE_INTEGER, from = interval[0] === '[', to = interval[1] === ']';
    if (!known(min)) return to ? `${max} or less` : `under ${max}`;
    if (!known(max)) return from ? `${min} or more` : `more than ${min}`;
    return from && to ? `${min} to ${max}` : `${from ? 'at least' : 'more than'} ${min} and ${to ? 'at most' : 'under'} ${max}`;
}

export async function executeTool(agent, name, args = {}, { ownJob = false } = {}) {
    const tool = availableTools(agent).get(name.replace(/^!/, ''));
    if (!tool) throw new Error(`Tool ${name} not found or disabled`);
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Tool arguments must be an object');
    const schema = tool.parameters;
    for (const key of Object.keys(args)) {
        if (!Object.hasOwn(schema.properties, key)) throw new Error(`Unknown argument: ${key}`);
    }
    const values = [];
    for (const [key, prop] of Object.entries(schema.properties)) {
        let value = args[key];
        // one left out is the parameter's default, as in a typed command (commands/index.js)
        if (value === undefined && !schema.required.includes(key)) { values.push(tool.command?.params?.[key]?.default); continue; }
        const valid = prop.type === 'integer' ? Number.isSafeInteger(value)
            : prop.type === 'number' ? typeof value === 'number' && Number.isFinite(value)
            : prop.type === 'object' && visionSettings(agent?.prompter?.profile, settings).buildingTools ? value !== null && typeof value === 'object' && !Array.isArray(value)
            : typeof value === prop.type;
        if (!valid) throw new Error(`Param '${key}' must be of type ${prop.type}`);
        const original = tool.command?.params?.[key];
        if (original?.domain) {
            const [min, max, interval = '[)'] = original.domain;
            if ((interval[0] === '[' ? value < min : value <= min) || (interval[1] === ']' ? value > max : value >= max))
                throw new Error(`Param '${key}' is outside its allowed range: ${rangeInWords(min, max, interval)}`);
        }
        if (['BlockName', 'ItemName', 'BlockOrItemName'].includes(original?.type)) {
            value = normalizeMinecraftName(value);
            if (value.endsWith('plank') || value.endsWith('seed')) value += 's';
            const block = original.type !== 'ItemName' && getBlockId(value) != null;
            const item = original.type !== 'BlockName' && getItemId(value) != null;
            if (!block && !item) {
                const kind = original.type === 'ItemName' ? 'items'
                    : original.type === 'BlockName' ? 'blocks' : 'both';
                const label = kind === 'items' ? 'item' : kind === 'blocks' ? 'block' : 'block or item';
                throw new Error(`Invalid ${label} type: ${value}.${matchingNameHint(value, kind)}`);
            }
        }
        values.push(value);
    }
    const unavailable = tool.command ? commandUnavailableMessage(agent, tool.name) : null;
    if (unavailable) return unavailable;
    // A model that calls stop in the middle of its work means what the bot is doing, not the work it was asked for:
    // it is told the bot has stopped and goes on. A stop from outside (the MindServer page) ends the work as well.
    if (tool.name === 'stop' && !ownJob) agent.agentSystem?.hold();
    if (tool.name === 'help') return 'Available native tools (use function calls; requestTools can grant available actions):\n' + getToolDocs(agent);
    return await tool.execute(agent, ...values);
}
