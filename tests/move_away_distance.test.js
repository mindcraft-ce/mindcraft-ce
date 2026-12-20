// moveAway goes the distance it is asked for, whatever is about. Getting away from enemies is a different move,
// avoidEnemies, and a caller that wants it in place of the plain move when enemies are near asks for it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import * as skills from '../src/agent/library/skills.js';

// A bot in cheat mode with a zombie 8 blocks off. In cheat mode moveAway asks for a path and teleports to its
// end, so the goal it walks to is seen without walking. avoidEnemies sets its goal and is stopped after it.
function botWithZombie({ zombie = true } = {}) {
    const mob = { id: 1, name: 'zombie', type: 'hostile', position: new Vec3(8, 64, 0) };
    const searched = [], goals = [], chat = [];
    const bot = {
        username: 'Bot', output: '', interrupt_code: false, registry: minecraftData('1.21.6'),
        entity: { position: new Vec3(0, 64, 0) },
        entities: zombie ? { 1: mob } : {},
        modes: { exists: () => true, isOn: name => name === 'cheat', pause() {}, unpause() {} },
        inventory: { items: () => [] },
        chat: message => chat.push(message),
        pathfinder: {
            setMovements() {}, stop() {},
            setGoal: goal => { goals.push(goal); bot.interrupt_code = true; },
            getPathTo: (movements, goal) => { searched.push(goal); return { path: [new Vec3(40, 64, 0)] }; },
        },
        nearestEntity: match => (zombie && match(mob) ? mob : null),
    };
    return { bot, searched, goals, chat };
}

test('moveAway goes the distance asked for with an enemy near', async () => {
    const { bot, searched, goals, chat } = botWithZombie();
    assert.equal(await skills.moveAway(bot, 30), true);
    assert.equal(goals.length, 0, 'no flight from the zombie');
    assert.equal(searched.length, 1);
    assert.equal(searched[0].goal.rangeSq, 30 * 30, 'thirty blocks from where it stood');
    assert.deepEqual(chat, ['/tp @s 40 64 0']);
});

test('moveAway asked to flee gets that far from the enemies near it', async () => {
    const { bot, searched, goals } = botWithZombie();
    await skills.moveAway(bot, 30, true);
    assert.equal(searched.length, 0);
    assert.equal(goals.length, 1);
    assert.equal(goals[0].goal.entity.name, 'zombie', 'away from the zombie');
    assert.equal(goals[0].goal.rangeSq, 31 * 31, 'as far as was asked for');
});

test('moveAway asked to flee with no enemy near makes the plain move', async () => {
    const { bot, searched, goals } = botWithZombie({ zombie: false });
    assert.equal(await skills.moveAway(bot, 30, true), true);
    assert.equal(goals.length, 0);
    assert.equal(searched[0].goal.rangeSq, 30 * 30);
});

// A chasing enemy keeps the flee loop running until its time limit, so the bot may have put real ground
// between itself and the threat even though it never reached the target distance. The timeout message
// says how far it actually got, not just that it failed.
test('avoidEnemies reports the distance it got when a chasing enemy outruns the flee', async () => {
    // The zombie stays 4 blocks away no matter where the bot goes, and the bot is stopped after one goal
    // so the loop runs to its time limit rather than escaping.
    const mob = { id: 1, name: 'zombie', type: 'hostile', position: new Vec3(4, 64, 0) };
    const chat = [];
    const bot = {
        username: 'Bot', output: '', interrupt_code: false, registry: minecraftData('1.21.6'),
        entity: { position: new Vec3(0, 64, 0) },
        entities: { 1: mob },
        modes: { exists: () => true, isOn: () => false, pause() {}, unpause() {} },
        inventory: { items: () => [] },
        chat: message => chat.push(message),
        pathfinder: {
            setMovements() {}, stop() {},
            setGoal: () => { bot.interrupt_code = false; }, // never escape: the loop runs to its limit
        },
        nearestEntity: match => (match(mob) ? mob : null),
    };
    // A short time limit so the test does not wait: the loop checks the clock each 500ms iteration.
    const started = Date.now();
    const result = await skills.avoidEnemies(bot, 12, 1);
    assert.equal(result, false, 'it did not reach 12 blocks from a chasing zombie');
    const message = bot.output;
    assert.match(message, /Could not get 12 away from the zombie in 1 seconds; got \d+(\.\d+)? away/, 'reports the distance it got');
    assert.ok(Date.now() - started >= 900, 'it waited about its time limit');
});
