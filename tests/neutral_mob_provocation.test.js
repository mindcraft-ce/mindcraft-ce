// When a mob that is not hostile by nature counts as the bot's enemy. A neutral mob (a wolf, a zombified
// piglin, an enderman) turns enemy only over what this bot did or what was done to this bot: not because it is
// angry at something else. A passive mob (a cow, a villager) never does, whatever the bot did to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import { isHostile, noteAggro, watchAggro } from '../src/agent/library/mobs.js';

const data = minecraftData('1.21.6');
let next_id = 100;

// A mob as mineflayer has it: its metadata is a list indexed by the game's metadata keys.
function mob(name, fields = {}) {
    const keys = data.entitiesByName[name].metadataKeys;
    const metadata = [];
    for (const [key, value] of Object.entries(fields)) metadata[keys.indexOf(key)] = value;
    return { id: next_id++, name, type: data.entitiesByName[name].type, position: new Vec3(3, 64, 0), metadata };
}

function watchedBot() {
    const bot = new EventEmitter();
    bot.registry = data;
    bot.entity = { id: 1, name: 'player', type: 'player', position: new Vec3(0, 64, 0) };
    bot.inventory = { slots: [] };
    watchAggro(bot);
    bot.emit('end');
    return bot;
}

const AGGRESSIVE = 4; // the "aggressive" bit of mob_flags: the mob is going at a target, whichever it is

test('a neutral mob angry at something else is not the bot\'s enemy', () => {
    const bot = watchedBot();
    // a wolf fighting a skeleton, a zombified piglin chasing another player
    for (const name of ['wolf', 'zombified_piglin', 'bee']) {
        const angry = mob(name, { mob_flags: AGGRESSIVE });
        bot.emit('entityUpdate', angry);
        assert.equal(isHostile(angry), false, name);
    }
    // an enderman stared at by someone else
    const enderman = mob('enderman', { creepy: true, mob_flags: AGGRESSIVE });
    bot.emit('entityUpdate', enderman);
    assert.equal(isHostile(enderman), false, 'enderman');
});

test('a neutral mob that hurt the bot, or that the bot hit, is the bot\'s enemy', () => {
    const bot = watchedBot();
    const piglin = mob('zombified_piglin');
    bot.emit('entityHurt', bot.entity, piglin);
    assert.equal(isHostile(piglin), true, 'it hurt the bot');

    const wolf = mob('wolf');
    bot.emit('entityHurt', wolf, bot.entity);
    assert.equal(isHostile(wolf), true, 'the bot hit it');

    const enderman = mob('enderman');
    noteAggro(enderman);
    assert.equal(isHostile(enderman), true, 'the bot set out to fight it');
});

test('once the bot has hit one of a group, the others that turn angry are its enemies too', () => {
    const bot = watchedBot();
    const struck = mob('zombified_piglin');
    bot.emit('entityHurt', struck, bot.entity);
    const friend = mob('zombified_piglin', { mob_flags: AGGRESSIVE });
    bot.emit('entityUpdate', friend);
    assert.equal(isHostile(friend), true, 'a zombified piglin of the group the bot provoked');
    const calm = mob('zombified_piglin');
    bot.emit('entityUpdate', calm);
    assert.equal(isHostile(calm), false, 'one that has not turned');
    const bear = mob('polar_bear', { mob_flags: AGGRESSIVE }); // a kind no other test here provokes
    bot.emit('entityUpdate', bear);
    assert.equal(isHostile(bear), false, 'an angry mob of another kind');
});

test('a passive mob is never the bot\'s enemy, whatever the bot did to it', () => {
    const bot = watchedBot();
    for (const name of ['cow', 'villager', 'sheep']) {
        const target = mob(name);
        noteAggro(target, 60000); // !attack on it
        bot.emit('entityHurt', target, bot.entity);
        assert.equal(isHostile(target), false, name);
    }
});

test('a mob that attacks on sight is hostile, and one that hurt the bot is whatever its kind', () => {
    const bot = watchedBot();
    assert.equal(isHostile(mob('zombie')), true);
    const hoglin = mob('hoglin');
    bot.emit('entityHurt', bot.entity, hoglin);
    assert.equal(isHostile(hoglin), true, 'a hoglin that hit the bot');
    const golem = mob('iron_golem');
    bot.emit('entityHurt', bot.entity, golem);
    assert.equal(isHostile(golem), false, 'not a fight to take on');
});
