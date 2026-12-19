// What !attack picks and how far it follows it. A mob attackNearest finds is one the fight goes after, however
// far within the search it is, and the bot itself is never a target, by name ("player") or handed in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Vec3 from 'vec3';
import { attackNearest, attackEntity } from '../src/agent/library/skills.js';
import settings from '../settings.js';
import { dies } from './helpers/deaths.js';

const require = createRequire(import.meta.url);

// A bot with a sword whose pvp plugin records what it is told to attack; `onAttack` plays the fight.
function swordBot(mobs, onAttack = () => {}) {
    const sword = { name: 'iron_sword', type: 3, count: 1 };
    const me = { id: 0, type: 'player', name: 'player', username: 'andy', position: new Vec3(0, 64, 0) };
    const bot = {
        registry: require('prismarine-registry')(settings.minecraft_version),
        username: 'andy', output: '', interrupt_code: false,
        entity: me,
        entities: { 0: me },
        heldItem: sword,
        inventory: { items: () => [sword], slots: {} },
        equip: async () => {},
        attacked: [],
        // a fight against the bot itself never ends: it is stopped at once, so the test fails rather than hangs
        pvp: { attack(entity) { bot.attacked.push(entity); if (entity === me) bot.interrupt_code = true; onAttack(entity); }, stop() {} },
        pathfinder: { movements: null, setMovements() {} },
        nearestEntity: () => null,
    };
    for (const mob of mobs) bot.entities[mob.id] = mob;
    return bot;
}

test('a mob found 30 blocks off is fought, not dropped as out of sight', async () => {
    const cow = { id: 5, type: 'animal', name: 'cow', position: new Vec3(30, 64, 0) };
    const bot = swordBot([cow], entity => { dies(entity); delete bot.entities[entity.id]; });
    assert.equal(await attackNearest(bot, 'cow', true), true);
    assert.deepEqual(bot.attacked, [cow]);
    assert.match(bot.output, /Successfully killed cow\./);
});

test('"attack player" with no other player about does not pick the bot itself', async () => {
    const bot = swordBot([]);
    assert.equal(await attackNearest(bot, 'player', true), false);
    assert.deepEqual(bot.attacked, []);
    assert.match(bot.output, /Could not find any player to attack\./);
});

test('"attack player" picks another player, not the bot standing nearer', async () => {
    const steve = { id: 9, type: 'player', name: 'player', username: 'Steve', position: new Vec3(3, 64, 0) };
    const bot = swordBot([steve], entity => { dies(entity); delete bot.entities[entity.id]; });
    assert.equal(await attackNearest(bot, 'player', true), true);
    assert.deepEqual(bot.attacked, [steve]);
});

test('the bot handed in as the target is refused, with a bow as with a sword', async () => {
    const bot = swordBot([]);
    assert.equal(await attackEntity(bot, bot.entity, true), false);
    assert.deepEqual(bot.attacked, []);

    const bow = { name: 'bow', type: 1, count: 1 }, arrows = { name: 'arrow', type: 2, count: 16 };
    const archer = swordBot([]);
    archer.inventory.items = () => [bow, arrows];
    archer.activateItem = () => { archer.attacked.push('arrow'); archer.interrupt_code = true; };
    archer.deactivateItem = () => {};
    assert.equal(await attackEntity(archer, archer.entity, true), false);
    assert.deepEqual(archer.attacked, []);
});
