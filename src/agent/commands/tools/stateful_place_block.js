import BaseTool from "../base_tool.js";
import CommandProperty from "../property.js";
import * as skills from "../../library/skills.js";
import { Vec3 } from 'vec3';
import { blockSnapshot } from './block_state.js';
import { assertActionOwner } from '../../action_context.js';
import { toolResult } from '../../tool_result.js';
import { normalizeMinecraftName, placedBlockName, placingItemName } from '../../../utils/mcdata.js';

const offsets = {north: [0, 0, -1], south: [0, 0, 1], east: [1, 0, 0], west: [-1, 0, 0]};
// A door or bed is two blocks. The skill's /setblock path sets both, so the
// explicit-state path must too: the other half, with the same states.
export function otherHalf(block, desired, x, y, z) {
    if (block.endsWith('_door')) {
        const upper = desired.half === 'upper';
        return {pos: new Vec3(x, y + (upper ? -1 : 1), z), states: {...desired, half: upper ? 'lower' : 'upper'}, ownStates: {...desired, half: upper ? 'upper' : 'lower'}};
    }
    if (block.endsWith('_bed')) {
        const head = desired.part === 'head';
        const [dx, , dz] = offsets[desired.facing ?? 'north'];
        const sign = head ? -1 : 1;
        return {pos: new Vec3(x + sign * dx, y, z + sign * dz), states: {...desired, part: head ? 'foot' : 'head'}, ownStates: {...desired, part: head ? 'head' : 'foot'}};
    }
    return null;
}

class PlaceBlockAtTool extends BaseTool {
    constructor() {
        const properties = new CommandProperty('properties', 'Optional desired block states as strings, e.g. {"facing":"north","half":"bottom"}. In normal mode directional placement currently supports stairs facing/half.', 'object', false);
        properties.schema = {additionalProperties: {type: 'string'}};
        super(
            "placeBlockAt",
            "Place a block at specific coordinates and verify the resulting state. Use properties to specify exact block states such as stairs facing and half. Inspect construction with inspectBlock or inspectBlocks when needed.",
            [
                new CommandProperty("type", "The block type to place.", "string", true),
                new CommandProperty("x", "The x coordinate.", "integer", true),
                new CommandProperty("y", "The y coordinate.", "integer", true),
                new CommandProperty("z", "The z coordinate.", "integer", true),
                new CommandProperty("placeOn", "The preferred side to place on: top, bottom, north, south, east, west, or side. Defaults to bottom.", "string", false), properties
            ]
        );
    }

    async execute(agent, type, x, y, z, placeOn = 'bottom', properties = {}) {
        type = normalizeMinecraftName(type);
        const bot = agent.bot, pos = new Vec3(x, y, z);
        if (!/^[a-z0-9_]+$/.test(type)) throw new Error('Invalid block type.');
        const block = bot.registry?.blocksByName?.[type] ? type : placedBlockName(type);
        const definition = bot.registry?.blocksByName?.[block];
        if (!definition) throw new Error(`Unknown block type: ${type}.`);
        if (!properties || typeof properties !== 'object' || Array.isArray(properties)) throw new Error('properties must be an object.');
        for (const [key, value] of Object.entries(properties)) {
            const state = definition.states?.find(s => s.name === key);
            const allowed = state?.values || (state?.type === 'bool' ? ['true', 'false'] : state?.type === 'int' ? Array.from({length: state.num_values}, (_, i) => String(i)) : []);
            if (typeof value !== 'string' || !state || !allowed.includes(value)) throw new Error(`Invalid state ${key}=${value} for ${block}.`);
        }
        const desired = Object.fromEntries(Object.entries(properties));
        const statesMatch = (snapshot, states) => snapshot.loaded && skills.placementMatches(snapshot.name, block) && Object.entries(states).every(([key,value]) => String(snapshot.properties[key]) === String(value));
        const matches = snapshot => statesMatch(snapshot, desired);
        // A door or bed is placed only when its other half stands where this
        // half says it should, with the same states: a lone half, a wrong
        // facing, or an old door already standing there is not the requested one.
        const otherHalfOf = snapshot => otherHalf(block, {...snapshot.properties, ...desired}, x, y, z);
        const halvesMatch = snapshot => {
            if (!matches(snapshot)) return false;
            const half = otherHalfOf(snapshot);
            return !half || statesMatch(blockSnapshot(bot, half.pos), half.states);
        };
        const before = blockSnapshot(bot, pos);
        // Under fair play a spot the bot hasn't seen is placed at as any other, never answered from what the server sent.
        if (!before.loaded && before.seen !== false) return toolResult('failed', `Chunk not loaded at ${pos}.`, 'unloaded');
        if (matches(before)) {
            const half = otherHalfOf(before);
            const other = half && blockSnapshot(bot, half.pos);
            // This half is in sight but the other isn't: say so rather than guess whether the whole one is there.
            if (other?.seen === false) return toolResult('failed', `This half is in place, but the bot hasn't seen ${half.pos}, where the other half goes; move to where it can see that spot, then try again.`, 'unseen');
            if (other && !other.loaded) return toolResult('failed', `Chunk not loaded at ${half.pos}, where the other half goes.`, 'unloaded');
            if (halvesMatch(before)) return toolResult('ok', `Already matches: ${JSON.stringify(before)}`);
        }
        if (!bot.modes.isOn('cheat') && Object.keys(desired).length && (!type.endsWith('_stairs') || Object.keys(desired).some(k => !['facing', 'half'].includes(k))))
            return toolResult('failed', 'Normal placement supports explicit facing and half only for stairs; other explicit block states are not supported.', 'unsupported_state');
        const actionFn = async () => {
            assertActionOwner(bot);
            if (Object.keys(desired).length && bot.modes.isOn('cheat')) {
                if (bot.restrict_to_inventory && !bot.inventory.findInventoryItem(placingItemName(type)))
                    return toolResult('blocked', `Cannot place ${type}: restricted to current inventory.`, 'missing_item');
                const stateList = states => Object.entries(states).map(([key, value]) => `${key}=${value}`).join(',');
                const partner = otherHalf(block, desired, x, y, z);
                // One half set without the other would leave a broken door. A spot
                // the bot hasn't seen is set as any other, as the target is.
                const partnerSnapshot = partner && blockSnapshot(bot, partner.pos);
                if (partnerSnapshot && !partnerSnapshot.loaded && partnerSnapshot.seen !== false)
                    return toolResult('failed', `Chunk not loaded at ${partner.pos}, where the other half goes.`, 'unloaded');
                bot.chat(`/setblock ${x} ${y} ${z} ${block}[${stateList(partner?.ownStates ?? desired)}]`);
                if (partner) bot.chat(`/setblock ${partner.pos.x} ${partner.pos.y} ${partner.pos.z} ${block}[${stateList(partner.states)}]`);
            } else {
                const placed = await skills.placeBlock(bot, type, x, y, z, placeOn, false, desired);
                if (!placed) return toolResult('failed', `Placement failed at ${pos}. ${bot.output || ''}`, 'placement_failed');
            }
            let actual;
            const deadline = Date.now() + 2500;
            do {
                assertActionOwner(bot);
                actual = blockSnapshot(bot, pos);
                if (halvesMatch(actual)) return toolResult('ok', `Placement verified: ${JSON.stringify(actual)}`, null, { progressed: true });
                await new Promise(resolve => setTimeout(resolve, 100));
            } while (Date.now() < deadline);
            const half = matches(actual) && otherHalfOf(actual);
            const otherSnapshot = half && blockSnapshot(bot, half.pos);
            const other = half ? ` The other half at ${half.pos} is ${JSON.stringify(otherSnapshot)}.` : '';
            const missing = [actual, otherSnapshot].find(snapshot => snapshot && !snapshot.loaded);
            return toolResult('failed', `Placement not verified. Expected ${JSON.stringify({name:block, properties:desired})}; observed ${JSON.stringify(actual)}.${other}`,
                !missing ? 'state_mismatch' : missing.seen === false ? 'unseen' : 'unloaded');
        };
        const code_return = await agent.actions.runAction('action:placeBlockAt', actionFn);
        return code_return;
    }
}

export default PlaceBlockAtTool;
