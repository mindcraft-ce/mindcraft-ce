// SPDX-License-Identifier: CC0-1.0
// Player names are unique on a server whatever their case, and a model often writes one in another case
// than the game's ("steve" for "Steve"). A player is found by the name as written first, and else by the
// same name in any case.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import * as world from '../src/agent/library/world.js';
import * as skills from '../src/agent/library/skills.js';

// A bot with `usernames` in view, each in its player list with an entity.
function botNear(...usernames) {
    const me = { id: 1, type: 'player', username: 'Andy', position: new Vec3(0, 64, 0) };
    const others = usernames.map((username, i) => ({ id: i + 2, type: 'player', username, position: new Vec3(i + 2, 64, 0) }));
    const entities = Object.fromEntries([me, ...others].map(e => [e.id, e]));
    const players = Object.fromEntries([me, ...others].map(e => [e.username, { username: e.username, entity: e }]));
    const bot = { username: 'Andy', entity: me, entities, players, output: '',
        inventory: { items: () => [], findInventoryItem: () => null },
        modes: { isOn: () => false, pause: () => {} } };
    return { bot, others };
}

test('a player named in another case is found', () => {
    const { bot, others } = botNear('Steve');
    assert.equal(world.getPlayerEntity(bot, 'steve'), others[0]);
    assert.equal(world.getPlayerEntity(bot, 'STEVE'), others[0]);
});

test('the name as written wins over one that differs only in case', () => {
    const { bot, others } = botNear('steve', 'Steve');
    assert.equal(world.getPlayerEntity(bot, 'Steve'), others[1]);
    assert.equal(world.getPlayerEntity(bot, 'steve'), others[0]);
});

test('a name that is no player near is still not found', () => {
    const { bot } = botNear('Steve');
    assert.equal(world.getPlayerEntity(bot, 'Alex'), null);
});

test('giveToPlayer finds a player named in another case', async () => {
    const { bot } = botNear('Steve');
    // With nothing to give, it stops once it has found the player.
    assert.equal(await skills.giveToPlayer(bot, 'oak_log', 'steve'), false);
    assert.doesNotMatch(bot.output, /Could not find/);
    assert.match(bot.output, /You do not have any oak_log/);
});
