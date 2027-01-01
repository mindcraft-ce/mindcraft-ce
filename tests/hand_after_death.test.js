// Which slot of the hotbar is in hand after a death: the server's is the first, so the bot's must be too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { firstSlotAfterDeath } from '../src/utils/mcdata.js';

test('a bot that comes back from a death has the first slot in hand, and a walk through a portal changes nothing', () => {
    const bot = Object.assign(new EventEmitter(), { quickBarSlot: 3, setQuickBarSlot: slot => { bot.quickBarSlot = slot; } });
    firstSlotAfterDeath(bot);
    bot.emit('respawn'); // into another dimension, alive
    assert.equal(bot.quickBarSlot, 3);
    bot.emit('death');
    bot.emit('respawn');
    assert.equal(bot.quickBarSlot, 0);
    bot.quickBarSlot = 5;
    bot.emit('respawn');
    assert.equal(bot.quickBarSlot, 5);
});
