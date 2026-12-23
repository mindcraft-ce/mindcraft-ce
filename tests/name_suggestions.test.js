// Invalid item and block names should point to matching catalogue entries without implying fuzzy matching.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import {
    initBot,
    getDetailedCraftingPlan,
    matchItemNames,
    matchBlockNames,
    matchingNameHint,
} from '../src/utils/mcdata.js';

async function loadGameData() {
    setSettings({ ...rootSettings, host: '127.0.0.1', port: 1, auth: 'offline' });
    const bot = initBot('GameData');
    bot.on('error', () => {});
    bot.emit('login');
    bot.end();
}

test('item and block name matches are ranked before the result limit is applied', async () => {
    await loadGameData();
    const allWoodItems = matchItemNames('wood', 200);
    const limitedWoodItems = matchItemNames('wood', 5);
    assert.deepEqual(limitedWoodItems, allWoodItems.slice(0, 5));
    const firstNonPrefix = allWoodItems.findIndex(name => !name.startsWith('wood'));
    const lastPrefix = allWoodItems.reduce((last, name, index) => name.startsWith('wood') ? index : last, -1);
    assert.ok(firstNonPrefix === -1 || lastPrefix < firstNonPrefix, allWoodItems.join(', '));

    const allStairs = matchBlockNames('stairs', 200);
    assert.ok(allStairs.includes('oak_stairs'), allStairs.join(', '));
    assert.deepEqual(matchBlockNames('stairs', 5), allStairs.slice(0, 5));
});

test('of the names that begin with the text, the ones most recipes use come first', async () => {
    await loadGameData();
    for (const metal of ['iron', 'gold', 'copper'])
        assert.equal(matchItemNames(metal, 5)[0], `${metal}_ingot`);
    assert.match(matchingNameHint('iron', 'items'), /: iron_ingot, /);
    // The others stay in alphabetical order: "log" is not to bring up the stripped logs first.
    const logs = matchItemNames('log', 200);
    assert.deepEqual(logs, [...logs].sort());
});

test('name matching handles empty, invalid, and zero-limit input safely', async () => {
    await loadGameData();
    assert.deepEqual(matchItemNames('', 10), []);
    assert.deepEqual(matchItemNames('   ', 10), []);
    assert.deepEqual(matchItemNames(':::', 10), []);
    assert.deepEqual(matchItemNames(null, 10), []);
    assert.deepEqual(matchItemNames('log', 0), []);
    assert.deepEqual(matchBlockNames(null, 10), []);
});

test('combined name hints preserve prefix ranking across item and block catalogues', async () => {
    await loadGameData();
    const hint = matchingNameHint('wood', 'both', 5);
    const names = hint.match(/: (.*)\.$/)?.[1]?.split(', ') ?? [];
    assert.equal(names.length, 5, hint);
    assert.ok(names.some(name => name.startsWith('wood')), hint);
    assert.ok(names.every(name => name.includes('wood')), hint);
    const prefixCount = names.filter(name => name.startsWith('wood')).length;
    assert.ok(prefixCount > 0, hint);
    const firstNonPrefix = names.findIndex(name => !name.startsWith('wood'));
    const lastPrefix = names.reduce((last, name, index) => name.startsWith('wood') ? index : last, -1);
    assert.ok(firstNonPrefix === -1 || lastPrefix < firstNonPrefix, hint);
});

test('matchingNameHint deduplicates item-and-block names and describes substring matches accurately', async () => {
    await loadGameData();
    const hint = matchingNameHint('oak_stair', 'both');
    assert.match(hint, /Matching items or blocks containing "oak_stair"/);
    const names = hint.match(/: (.*)\.$/)?.[1]?.split(', ') ?? [];
    assert.ok(names.length > 0, hint);
    assert.deepEqual(names, [...new Set(names)], hint);
    assert.doesNotMatch(matchingNameHint('not_a_catalogue_name', 'items'), /Matching/);
    assert.throws(() => matchingNameHint('oak', 'unknown'), /kind must be/);
});

test('detailed crafting plans suggest matching item names, not fuzzy corrections', async () => {
    await loadGameData();
    const plan = getDetailedCraftingPlan('planks', 4, {});
    assert.match(plan, /Invalid input/);
    assert.match(plan, /Matching items containing "planks"/);
    assert.match(plan, /acacia_planks/);

    const valid = getDetailedCraftingPlan('acacia_planks', 4, {});
    assert.doesNotMatch(valid, /Matching items/);
    const none = getDetailedCraftingPlan('zzzqqq', 1, {});
    assert.match(none, /Invalid input/);
    assert.doesNotMatch(none, /Matching items/);
    const invalidCount = getDetailedCraftingPlan('acacia_planks', 0, {});
    assert.match(invalidCount, /Invalid input/);
    assert.doesNotMatch(invalidCount, /Matching items/);
});

test('craftRecipe suggests only invalid item names, not valid items with no recipe', async () => {
    await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const makeBot = () => ({
        output: '',
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { slots: [], items: () => [] },
        recipesFor: () => [],
    });

    const badName = makeBot();
    assert.equal(await craftRecipe(badName, 'planks', 1), false);
    assert.match(badName.output, /Matching items containing "planks"/);
    assert.match(badName.output, /acacia_planks/);

    const validNoRecipe = makeBot();
    assert.equal(await craftRecipe(validNoRecipe, 'oak_log', 1), false);
    assert.doesNotMatch(validNoRecipe.output, /Matching items/);
});


test('native tool argument validation gives the same item-name hint as text commands', async () => {
    const bot = await loadGameData();
    const { executeTool } = await import('../src/agent/commands/tool_registry.js');
    const agent = {
        name: 'Bot',
        bot,
        blocked_actions: [],
        actions: { currentActionLabel: '' },
        isIdle: () => true,
        prompter: { profile: {} },
    };

    await assert.rejects(
        executeTool(agent, 'craftRecipe', { recipe_name: 'planks', num: 1 }),
        /Invalid item type: planks\. Matching items containing "planks": .*acacia_planks/,
    );
});
