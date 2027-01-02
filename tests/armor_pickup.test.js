// Armor a bot picks up goes on by itself. One that the server won't let it put on is tried again, and then let be: an
// error nobody handles would end the bot's process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { armorPlugin } from '../src/utils/armor_pickup.js';

const helmet = { name: 'golden_helmet', type: 7, slot: 36 };

/** A bot that has the plugin, whose server lets armor on or not as `equip` says. */
function botWith(equip) {
    const tried = [];
    const bot = Object.assign(new EventEmitter(), {
        username: 'Bot', supportFeature: () => false,
        inventory: { slots: [...Array(36).fill(null), helmet], items: () => [helmet] },
        equip: (item, where) => { tried.push([item.name, where]); return equip(tried.length); },
    });
    armorPlugin(bot);
    const collect = (username, item = helmet) => bot.emit('playerCollect', { username }, { getDroppedItem: () => item });
    return { bot, tried, collect };
}

test('armor picked up that the server refuses is tried again, and nothing is thrown that nobody handles', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const unhandled = [];
    const note = error => unhandled.push(error.message);
    process.on('unhandledRejection', note);
    t.after(() => process.off('unhandledRejection', note));
    const pass = async ms => { t.mock.timers.tick(ms); for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };

    const { bot, tried, collect } = botWith(times => (times < 2 ? Promise.reject(new Error('the server refused it (status 50)')) : Promise.resolve()));
    assert.equal(typeof bot.armorManager.equipAll, 'function', 'the rest of the plugin is there');
    collect('Bot');
    await pass(100);
    assert.deepEqual(tried, [['golden_helmet', 'head']], 'once: the plugin does not do it beside this');
    await pass(2000);
    assert.equal(tried.length, 2, 'again a little later');
    await pass(10000);
    assert.equal(tried.length, 2, 'it is on');

    t.mock.method(console, 'warn', () => {});
    const never = botWith(() => Promise.reject(new Error('the server refused it')));
    never.collect('Bot');
    await pass(100);
    for (let i = 0; i < 5; i++) await pass(2000);
    assert.equal(never.tried.length, 3, 'then it is let be');
    assert.deepEqual(unhandled, []);
});

test('what others pick up, and what is no armor, is left alone', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { tried, collect } = botWith(() => Promise.resolve());
    collect('Somebody');
    collect('Bot', { name: 'bread', type: 3 });
    t.mock.timers.tick(5000);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(tried, []);
});
