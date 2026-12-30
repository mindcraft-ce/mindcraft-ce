// Many things can be made in several ways: a chest from any planks, a torch from coal or charcoal. What the bot is told
// it lacks is what it lacks of the way it is closest to, going by what it carries, and a plan goes that way.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import * as mc from '../src/utils/mcdata.js';
import { loadGameData } from './helpers/digging_bot.js';

loadGameData();
const { craftRecipe } = await import('../src/agent/library/skills.js');

/** What craftRecipe says to a bot that carries `items`, too little for anything. */
async function said(itemName, items) {
    const slots = Object.entries(items).map(([name, count]) => ({ name, count, type: mc.getItemId(name) }));
    const bot = { output: '', entity: { position: new Vec3(0, 64, 0) }, recipesFor: () => [], inventory: { slots, items: () => slots } };
    assert.equal(await craftRecipe(bot, itemName, 1), false);
    return bot.output;
}

test('a bot with birch hears what birch it lacks, not oak', async () => {
    assert.match(await said('chest', { birch_planks: 6 }), /You do not have the resources to craft a chest\. It requires: birch_planks: 8\. You are missing: 2 birch_planks\./);
    assert.match(await said('stone_pickaxe', { cobbled_deepslate: 2, stick: 1 }), /requires: cobbled_deepslate: 3, stick: 2\. You are missing: 1 cobbled_deepslate, 1 stick\./);
});

test('what it can make of what it carries counts as nearer', async () => {
    assert.match(await said('chest', { birch_log: 2 }), /missing: 8 birch_planks\./);
    assert.match(await said('chest', { birch_log: 1, spruce_log: 2 }), /missing: 8 spruce_planks\./);
    assert.match(await said('chest', { birch_planks: 7, spruce_log: 2 }), /missing: 8 spruce_planks\./);
});

test('with nothing for any of them, it is the most common way', async () => {
    assert.match(await said('chest', {}), /requires: oak_planks: 8\. You are missing: 8 oak_planks\./);
    assert.match(await said('chest', { dirt: 12 }), /missing: 8 oak_planks\./);
    assert.match(await said('torch', { stick: 1 }), /missing: 1 coal\./);
});

test('a way that takes fewer things is no nearer when the bot has nothing for it', () => {
    // Nine nuggets, or a block, for nine ingots, say: the first way stands until the bag speaks for another.
    for (const name of mc.getAllItems().map(item => item.name)) {
        const recipes = mc.getItemCraftingRecipes(name);
        if (recipes?.length) assert.deepEqual(mc.closestRecipe(name, {}), recipes[0], name);
    }
});

const plan = (item, count, items) => mc.getDetailedCraftingPlan(item, count, items);

test('a plan goes by what the bot carries', () => {
    const chest = plan('chest', 1, { birch_planks: 8 });
    assert.match(chest, /You have all items required/);
    assert.match(chest, /Craft 8 birch_planks -> 1 chest/);
    assert.doesNotMatch(chest, /oak/);
    assert.match(plan('chest', 1, { birch_log: 2 }), /You have all items required[^]*Craft 2 birch_log -> 8 birch_planks\nCraft 8 birch_planks -> 1 chest/);
    assert.match(plan('chest', 2, { birch_log: 3 }), /missing the following items:\n- 1 birch_log\n/);
    assert.match(plan('torch', 4, { charcoal: 1, stick: 1 }), /You have all items required/);
    assert.match(plan('stone_pickaxe', 1, { cobbled_deepslate: 3, birch_planks: 2 }), /You have all items required[^]*Craft 2 birch_planks -> 4 stick/);
});

test('with nothing in the bag a plan goes the most common way', () => {
    assert.match(plan('chest', 1, {}), /missing the following items:\n- 2 oak_log\n[^]*Any varient of wood/);
});

test('a plan never goes round in a circle, whatever the bot carries', () => {
    // Wool of any color can be dyed another, so a bot with dye could be told to make white wool from gray and gray from white.
    const everything = Object.fromEntries(mc.getAllItems().filter(item => /_dye$|_wool$|_planks$|_block$|_log$|_wood$|nugget|slab|copper|terracotta|glass|carpet|bed$|candle|bundle|harness/.test(item.name)).map(item => [item.name, 1]));
    for (const { name } of mc.getAllItems()) for (const bag of [{}, everything]) {
        const { [name]: _own, ...rest } = bag;
        assert.doesNotThrow(() => plan(name, 3, rest), `${name}`);
    }
});
