// What !consume says: why something isn't eaten, before the bot tries, whether it was eaten, and what a meal gave.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import minecraftData from 'minecraft-data';
import { consume, shouldEatToHeal } from '../src/agent/library/skills.js';

const FOODS = Object.fromEntries(Object.entries({ bread: 5, beef: 3, cooked_beef: 8, potato: 1, baked_potato: 5, golden_apple: 4, honey_bottle: 6, salmon_bucket: 2 })
    .map(([name, foodPoints]) => [name, { name, foodPoints }]));

/** A bot with one of each of these, which eats as the game does: the server's word on its hunger comes after the meal. */
function eater(items, { food = 10, gameMode = 'survival' } = {}) {
    const bag = items.map((name, slot) => ({ name, slot, type: slot + 1, count: 1 }));
    const bot = Object.assign(new EventEmitter(), {
        output: '', food, game: { gameMode }, interrupt_code: false, tried: [], registry: { foodsByName: FOODS },
        equip: item => { bot.held = item; return Promise.resolve(); },
        consume: () => {
            bot.tried.push(bot.held.name);
            bot.held.count--;
            setTimeout(() => { bot.food = Math.min(20, bot.food + (FOODS[bot.held.name]?.foodPoints ?? 0)); }, 100);
            return Promise.resolve();
        },
    });
    bot.inventory = {
        slots: bag, items: () => bag.filter(item => item.count > 0),
        findInventoryItem: name => bag.find(item => item.name === name && item.count > 0) ?? null,
    };
    return bot;
}

test('what is no food is not tried, since using it does something else', async () => {
    const bot = eater(['egg', 'salmon_bucket']);
    assert.equal(await consume(bot, 'egg'), false);
    assert.match(bot.output, /egg can't be eaten or drunk/);
    assert.equal(await consume(bot, 'salmon_bucket'), false, 'the game data has it among the foods');
    assert.deepEqual(bot.tried, []);
});

test('a full bot is told that it is full, and does not try', async () => {
    const bot = eater(['bread', 'golden_apple', 'milk_bucket', 'honey_bottle'], { food: 20 });
    assert.equal(await consume(bot, 'bread'), false);
    assert.equal(await consume(bot, 'honey_bottle'), false, 'mineflayer refuses it');
    assert.match(bot.output, /You are full/);
    assert.deepEqual(bot.tried, []);
    assert.equal(await consume(bot, 'golden_apple'), true, 'one can be eaten for what else it does');
    assert.equal(await consume(bot, 'milk_bucket'), true);
    assert.equal(await consume(eater(['bread'], { food: 20, gameMode: 'creative' }), 'bread'), true, 'nobody is full in creative');
});

test('a meal says what it gave, and raw food what it gives cooked', async () => {
    const bot = eater(['bread', 'beef', 'potato', 'milk_bucket']);
    assert.equal(await consume(bot, 'bread'), true);
    assert.match(bot.output, /Consumed bread\. Your hunger is at 15 of 20, up from 10\.$/m);
    assert.equal(await consume(bot, 'beef'), true);
    assert.match(bot.output, /Consumed beef\. Your hunger is at 18 of 20, up from 15\. Cooked it gives 8, raw 3\./);
    assert.equal(await consume(bot, 'potato'), true);
    assert.match(bot.output, /Consumed potato\. .* Cooked it gives 5, raw 1\./);
    assert.equal(await consume(bot, 'milk_bucket'), true);
    assert.match(bot.output, /Consumed milk_bucket\.$/m, 'a drink fills nobody');
});

test('a meal put down half eaten is told as that, not as eaten', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const answer = async meal => {
        let told = null;
        meal.then(value => { told = value; });
        for (let i = 0; i < 40 && told === null; i++) { await new Promise(resolve => setImmediate(resolve)); t.mock.timers.tick(100); }
        return told;
    };
    const bot = eater(['bread']);
    bot.consume = () => Promise.resolve(); // as it ends when the item in hand changes
    assert.equal(await answer(consume(bot, 'bread')), false);
    assert.match(bot.output, /You put the bread down before it was eaten\./);
    assert.doesNotMatch(bot.output, /Consumed/);

    const picksUp = eater(['bread']);
    picksUp.consume = () => { picksUp.food = 15; return Promise.resolve(); };
    assert.equal(await answer(consume(picksUp, 'bread')), true, 'another loaf was picked up meanwhile, so the hunger tells');
    const creative = eater(['bread'], { gameMode: 'creative' });
    creative.consume = () => Promise.resolve();
    assert.equal(await answer(consume(creative, 'bread')), true, 'nothing is used up in creative');
});

test('a bucket with a fish in it is no food to heal with either', () => {
    const { foodsByName } = minecraftData('26.1.2');
    const hurt = name => shouldEatToHeal({ health: 8, food: 10, registry: { foodsByName }, inventory: { items: () => [{ name }] } });
    assert.ok(foodsByName.salmon_bucket, 'the game data has it among the foods');
    assert.equal(hurt('salmon_bucket'), false);
    assert.equal(hurt('salmon'), true);
});
