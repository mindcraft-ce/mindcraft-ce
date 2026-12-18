import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { useToolOn, useToolOnBlock, breakBlockAt } from '../src/agent/library/skills.js';
import { getToolDefinitions, executeTool } from '../src/agent/commands/tool_registry.js';
import { getCommand } from '../src/agent/commands/index.js';

test('survival use accepts a bare hand and rejects a missing inventory tool', async () => {
    const calls = [];
    const bot = {
        output: '',
        inventory: { slots: [] },
        game: { gameMode: 'survival' },
        async unequip(slot) { calls.push(slot); },
        async activateItem() { calls.push('activated'); },
    };
    assert.equal(await useToolOn(bot, 'hand', 'nothing'), true);
    assert.deepEqual(calls, ['hand', 'activated']);
    assert.equal(await useToolOn(bot, 'shears', 'nothing'), false);
    assert.deepEqual(calls, ['hand', 'activated']);
});

test('right-clicking a block with a pickaxe is rejected with mining guidance', async () => {
    const bot = {
        output: '',
        activateBlock: () => { throw new Error('must not right-click'); },
        pathfinder: { setMovements: () => { throw new Error('must not move'); } },
    };
    assert.equal(await useToolOnBlock(bot, 'diamond_pickaxe', { name: 'obsidian' }), false);
    assert.match(bot.output, /does not mine or break obsidian/);
    assert.match(bot.output, /collectBlocks or breakBlockAt/);
});

test('right-clicking entities or nothing with a pickaxe is also rejected', async () => {
    const calls = [];
    const bot = {
        output: '',
        inventory: { slots: [{ name: 'diamond_pickaxe', count: 1 }] },
        game: { gameMode: 'survival' },
        useOn() { calls.push('useOn'); return Promise.resolve(); },
        activateItem() { calls.push('activateItem'); },
    };
    assert.equal(await useToolOn(bot, 'diamond_pickaxe', 'sheep'), false);
    assert.equal(await useToolOn(bot, 'minecraft:diamond_pickaxe', 'nothing'), false);
    assert.deepEqual(calls, []);
    assert.match(bot.output, /does not mine or break blocks/);
});

test('breakBlockAt is a native mining tool and useOn says it does not mine', () => {
    const breakBlock = getToolDefinitions({}).find(tool => tool.function.name === 'breakBlockAt');
    assert.ok(breakBlock);
    assert.deepEqual(breakBlock.function.parameters.required, ['x', 'y', 'z']);
    assert.match(breakBlock.function.description, /Mine\/break the single block/);
    assert.match(getCommand('!collectBlocks').description, /Mine and collect/);
    assert.match(getCommand('!useOn').description, /NOT break or mine/);
});

test('breakBlockAt rejects unloaded, air and unbreakable blocks and out-of-range coordinates', async () => {
    const bot = { output: '', blockAt: () => null };
    assert.equal(await breakBlockAt(bot, 1, 64, 0), false);
    assert.match(bot.output, /not loaded or visible/);

    bot.output = '';
    bot.blockAt = () => ({ name: 'air', diggable: false, position: new Vec3(1, 64, 0) });
    assert.equal(await breakBlockAt(bot, 1, 64, 0), false);
    assert.match(bot.output, /Skipping block/);

    bot.output = '';
    bot.blockAt = () => ({ name: 'bedrock', diggable: false, hardness: -1, position: new Vec3(1, 64, 0) });
    assert.equal(await breakBlockAt(bot, 1, 64, 0), false);
    assert.match(bot.output, /unbreakable/);

    await assert.rejects(executeTool({}, 'breakBlockAt', {x: 1, y: 400, z: 0}), /outside its allowed range/);
    await assert.rejects(executeTool({}, 'breakBlockAt', {x: 40000000, y: 64, z: 0}), /outside its allowed range/);
});
