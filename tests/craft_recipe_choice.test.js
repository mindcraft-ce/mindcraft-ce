// An item can have several recipes, and the bot may hold enough for some of them more times than others.
// craftRecipe is asked to craft a recipe a number of times, so it picks the recipe it can make that many
// times: the first that reaches the number asked, or else the one that comes closest, with the others
// making up the rest. Sticks come from oak planks and birch planks alike, and torches from coal or charcoal.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import PrismarineRecipe from 'prismarine-recipe';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';

// craftRecipe reads recipes from mcdata.js, which loads its game data when a bot logs in. A bot pointed at
// a closed port never connects; telling it that it logged in loads the data all the same.
async function loadGameData() {
    setSettings({ ...rootSettings, host: '127.0.0.1', port: 1, auth: 'offline' });
    const mc = await import('../src/utils/mcdata.js');
    const bot = mc.initBot('GameData');
    bot.on('error', () => {});
    bot.emit('login');
    bot.end();
    return mc;
}

/**
 * A bot carrying `items` that crafts sticks by hand. Its recipe book lists the bamboo recipe (two bamboo
 * for one stick) before the planks recipe (two planks for four sticks), as the game may.
 */
function stickCrafter(mc, items) {
    const id = name => mc.getItemId(name);
    // Slots 0 to 8 are the crafting grid and the armor; what the bot carries starts at 9.
    const slots = [...Array(9).fill(null), ...Object.entries(items).map(([name, count]) => ({ name, count, type: id(name) }))];
    const bamboo = { name: 'bamboo', result: { id: id('stick'), count: 1 }, inShape: [[{ id: id('bamboo'), count: 1 }], [{ id: id('bamboo'), count: 1 }]] };
    const planks = { name: 'planks', result: { id: id('stick'), count: 4 }, inShape: [[{ id: id('oak_planks'), count: 1 }], [{ id: id('oak_planks'), count: 1 }]] };
    const crafted = [];
    const bot = {
        output: '', interrupt_code: false,
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { slots, items: () => slots.filter(Boolean) },
        // Like mineflayer's, the list holds the recipes the bot can make at least once.
        recipesFor: (_id, _meta, _count, table) => (table ? [] : [bamboo, planks].filter(r =>
            Object.entries(mc.ingredientsFromPrismarineRecipe(r)).every(([name, n]) => (items[name] ?? 0) >= n))),
        craft: async (recipe, count) => { crafted.push([recipe.name, count]); },
        armorManager: { equipAll: async () => {} },
    };
    return { bot, crafted };
}

/**
 * A bot carrying `items` that crafts from the game's own recipes, as mineflayer hands them out, and whose
 * inventory changes as it crafts. With `table`, a crafting table stands next to it.
 */
function gameCrafter(mc, items, { table = false } = {}) {
    const { Recipe } = PrismarineRecipe(rootSettings.minecraft_version);
    const counts = { ...items };
    const slots = () => [...Array(9).fill(null), ...Object.entries(counts).filter(([, count]) => count > 0)
        .map(([name, count]) => ({ name, count, type: mc.getItemId(name) }))];
    const count = itemId => counts[mc.getItemName(itemId)] ?? 0;
    const tableBlock = { name: 'crafting_table', position: new Vec3(1, 64, 0) };
    const crafted = [];
    const bot = {
        output: '', interrupt_code: false,
        entity: { position: new Vec3(0, 64, 0) },
        get inventory() {
            const now = slots();
            return { slots: now, items: () => now.filter(Boolean) };
        },
        findBlocks: () => (table ? [tableBlock.position] : []),
        blockAt: position => (table && position.equals(tableBlock.position) ? tableBlock : null),
        // Like mineflayer's: the recipes the bot can make at least once, at a table only when it has one.
        recipesFor: (itemId, meta, _count, craftingTable) => Recipe.find(itemId, meta).filter(recipe =>
            (!recipe.requiresTable || craftingTable) && recipe.delta.every(d => count(d.id) + d.count >= 0)),
        craft: async (recipe, times, craftingTable) => {
            assert.ok(!recipe.requiresTable || craftingTable, 'a table recipe is crafted at the table');
            for (const d of recipe.delta) {
                const name = mc.getItemName(d.id);
                counts[name] = (counts[name] ?? 0) + d.count * times;
                assert.ok(counts[name] >= 0, `held enough ${name}`);
            }
            const used = recipe.delta.filter(d => d.count < 0).map(d => mc.getItemName(d.id)).sort();
            crafted.push([used.join('+'), times]);
        },
        armorManager: { equipAll: async () => {} },
    };
    return { bot, crafted, counts };
}

// ---- The plan ----------------------------------------------------------------------------------------

test('one recipe makes it all when one can, the first such in the order given', async () => {
    const { planCrafts } = await loadGameData();
    const recipes = [{ oak_planks: 2 }, { birch_planks: 2 }];
    assert.deepEqual(planCrafts({ oak_planks: 4, birch_planks: 4 }, recipes, 2),
        { crafts: [{ recipe: 0, num: 2 }], num: 2, limitingResources: [] });
    assert.deepEqual(planCrafts({ oak_planks: 2, birch_planks: 4 }, recipes, 2),
        { crafts: [{ recipe: 1, num: 2 }], num: 2, limitingResources: [] });
});

test('when no recipe makes it all, the one that makes the most goes first and another makes the rest', async () => {
    const { planCrafts } = await loadGameData();
    const recipes = [{ oak_planks: 2 }, { birch_planks: 2 }];
    assert.deepEqual(planCrafts({ oak_planks: 2, birch_planks: 4 }, recipes, 3),
        { crafts: [{ recipe: 1, num: 2 }, { recipe: 0, num: 1 }], num: 3, limitingResources: [] });
});

test('as many recipes as it takes are used, each once', async () => {
    const { planCrafts } = await loadGameData();
    const recipes = [{ oak_planks: 2 }, { birch_planks: 2 }, { spruce_planks: 2 }];
    const plan = planCrafts({ oak_planks: 2, birch_planks: 2, spruce_planks: 3 }, recipes, 3);
    assert.deepEqual(plan.crafts, [{ recipe: 0, num: 1 }, { recipe: 1, num: 1 }, { recipe: 2, num: 1 }]);
    assert.equal(plan.num, 3);
});

test('a step takes only what is still wanted, even from a recipe that could make more', async () => {
    const { planCrafts } = await loadGameData();
    const recipes = [{ oak_planks: 2 }, { birch_planks: 2 }];
    assert.deepEqual(planCrafts({ oak_planks: 6, birch_planks: 8 }, recipes, 5).crafts,
        [{ recipe: 1, num: 4 }, { recipe: 0, num: 1 }]);
});

test('when all the recipes together fall short, it plans what they can and names what each ran out of', async () => {
    const { planCrafts } = await loadGameData();
    const recipes = [{ oak_planks: 2 }, { birch_planks: 2 }];
    assert.deepEqual(planCrafts({ oak_planks: 2, birch_planks: 4 }, recipes, 5),
        { crafts: [{ recipe: 1, num: 2 }, { recipe: 0, num: 1 }], num: 3, limitingResources: ['oak_planks', 'birch_planks'] });
});

test('recipes that share an ingredient draw on one count of it', async () => {
    const { planCrafts } = await loadGameData();
    const torches = [{ charcoal: 1, stick: 1 }, { coal: 1, stick: 1 }];
    // Three sticks make three torches, however the coal and charcoal are split.
    assert.deepEqual(planCrafts({ charcoal: 2, coal: 2, stick: 3 }, torches, 4),
        { crafts: [{ recipe: 0, num: 2 }, { recipe: 1, num: 1 }], num: 3, limitingResources: ['charcoal', 'stick'] });
    // When the sticks run out first, they are what is missing.
    assert.deepEqual(planCrafts({ charcoal: 1, coal: 4, stick: 3 }, torches, 4),
        { crafts: [{ recipe: 1, num: 3 }], num: 3, limitingResources: ['stick'] });
    // With sticks to spare, the coal and the charcoal both run out.
    assert.deepEqual(planCrafts({ charcoal: 1, coal: 2, stick: 9 }, torches, 4),
        { crafts: [{ recipe: 1, num: 2 }, { recipe: 0, num: 1 }], num: 3, limitingResources: ['charcoal', 'coal'] });
});

test('shared ingredients in different ratios use the combination that makes the most', async () => {
    const { planCrafts } = await loadGameData();
    // Real 1.21.11 magenta dye recipes: greedy takes blue+red+pink once, while the other two make two.
    const recipes = [
        { blue_dye: 1, red_dye: 1, pink_dye: 1 },
        { blue_dye: 1, red_dye: 2, white_dye: 1 },
        { purple_dye: 1, pink_dye: 1 },
    ];
    assert.deepEqual(planCrafts({ blue_dye: 1, red_dye: 2, pink_dye: 1, white_dye: 1, purple_dye: 1 }, recipes, 2),
        { crafts: [{ recipe: 1, num: 1 }, { recipe: 2, num: 1 }], num: 2, limitingResources: [] });

    const generic = planCrafts({ A: 7, B: 5, C: 6 }, [{ A: 3 }, { A: 2, B: 2 }, { A: 3, C: 1 }], 3);
    assert.equal(generic.num, 3);
});

test('an ingredient the inventory does not list counts as none', async () => {
    const { planCrafts } = await loadGameData();
    assert.deepEqual(planCrafts({ oak_planks: 2 }, [{ birch_planks: 2 }, { oak_planks: 2 }], 2),
        { crafts: [{ recipe: 1, num: 1 }], num: 1, limitingResources: ['birch_planks', 'oak_planks'] });
    assert.deepEqual(planCrafts({}, [{ oak_planks: 2 }], 1),
        { crafts: [], num: 0, limitingResources: ['oak_planks'] });
});

test('the inventory handed in is left as it was', async () => {
    const { planCrafts } = await loadGameData();
    const inventory = { oak_planks: 2, birch_planks: 4 };
    planCrafts(inventory, [{ oak_planks: 2 }, { birch_planks: 2 }], 3);
    assert.deepEqual(inventory, { oak_planks: 2, birch_planks: 4 });
});

test('asked for nothing, or with no recipes, it plans nothing', async () => {
    const { planCrafts } = await loadGameData();
    assert.deepEqual(planCrafts({ oak_planks: 4 }, [{ oak_planks: 2 }], 0), { crafts: [], num: 0, limitingResources: [] });
    assert.deepEqual(planCrafts({ oak_planks: 4 }, [], 2), { crafts: [], num: 0, limitingResources: [] });
});

// ---- craftRecipe -------------------------------------------------------------------------------------

test('asked to craft sticks twice, craftRecipe uses the recipe it can make twice', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const { bot, crafted } = stickCrafter(mc, { bamboo: 2, oak_planks: 4 });
    assert.equal(await craftRecipe(bot, 'stick', 2), true);
    assert.deepEqual(crafted, [['planks', 2]]);
});

test('when no recipe reaches the number asked, craftRecipe makes the rest with another', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const { bot, crafted } = stickCrafter(mc, { bamboo: 2, oak_planks: 4 });
    assert.equal(await craftRecipe(bot, 'stick', 3), true);
    assert.deepEqual(crafted, [['planks', 2], ['bamboo', 1]]);
    assert.match(bot.output, /Successfully crafted stick/);
});

test('when all its recipes fall short, craftRecipe crafts what they can and says what ran out', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const { bot, crafted } = stickCrafter(mc, { bamboo: 2, oak_planks: 4 });
    assert.equal(await craftRecipe(bot, 'stick', 5), true);
    assert.deepEqual(crafted, [['planks', 2], ['bamboo', 1]]);
    assert.match(bot.output, /Not enough bamboo and oak_planks to craft 5, crafted 3\./);
});

test('the first recipe is kept when it can be made as many times as asked', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const { bot, crafted } = stickCrafter(mc, { bamboo: 4, oak_planks: 4 });
    assert.equal(await craftRecipe(bot, 'stick', 2), true);
    assert.deepEqual(crafted, [['bamboo', 2]]);
});

// ---- craftRecipe on the game's own recipes ------------------------------------------------------------

test('sticks come from oak and birch planks together', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const { bot, crafted, counts } = gameCrafter(mc, { oak_planks: 2, birch_planks: 2 });
    assert.equal(await craftRecipe(bot, 'stick', 2), true);
    assert.deepEqual(crafted.map(([used]) => used).sort(), ['birch_planks', 'oak_planks']);
    assert.equal(counts.stick, 8);
    assert.match(bot.output, /you now have 8 stick\./);
});

test('torches come from coal and charcoal together, on one stack of sticks', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const { bot, crafted, counts } = gameCrafter(mc, { coal: 1, charcoal: 2, stick: 3 });
    assert.equal(await craftRecipe(bot, 'torch', 4), true);
    assert.deepEqual(crafted, [['charcoal+stick', 2], ['coal+stick', 1]]);
    assert.equal(counts.torch, 12);
    assert.equal(counts.stick, 0);
    assert.match(bot.output, /Not enough charcoal and coal to craft 4, crafted 3\. You now have 12 torch\./);
});

test('chests come from oak and birch planks together, at a crafting table', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const { bot, crafted, counts } = gameCrafter(mc, { oak_planks: 10, birch_planks: 8 }, { table: true });
    assert.equal(await craftRecipe(bot, 'chest', 2), true);
    assert.deepEqual([...crafted].sort(), [['birch_planks', 1], ['oak_planks', 1]]);
    assert.equal(counts.chest, 2);
    assert.equal(counts.oak_planks + counts.birch_planks, 2);
});

test('furnaces come from cobblestone and cobbled deepslate together', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const { bot, crafted, counts } = gameCrafter(mc, { cobblestone: 9, cobbled_deepslate: 16 }, { table: true });
    assert.equal(await craftRecipe(bot, 'furnace', 3), true);
    assert.deepEqual(crafted, [['cobbled_deepslate', 2], ['cobblestone', 1]]);
    assert.equal(counts.furnace, 3);
    assert.match(bot.output, /Successfully crafted furnace, you now have 3 furnace\./);
});

test('magenta dye crafts from the two recipes that can together, not the greedy single one', async () => {
    const mc = await loadGameData();
    const { craftRecipe } = await import('../src/agent/library/skills.js');
    const { bot, crafted, counts } = gameCrafter(mc, { blue_dye: 1, red_dye: 2, pink_dye: 1, white_dye: 1, purple_dye: 1 }, { table: true });
    assert.equal(await craftRecipe(bot, 'magenta_dye', 2), true);
    assert.deepEqual(crafted.map(([used]) => used).sort(), ['blue_dye+red_dye+white_dye', 'pink_dye+purple_dye']);
    assert.ok(counts.magenta_dye >= 2);
});
