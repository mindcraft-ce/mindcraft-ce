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
// says how far off the enemy is, not just that it failed.
test('avoidEnemies says how far off the enemy is when a chasing enemy outruns the flee', async () => {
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
            setGoal() {}, // never escape: the loop runs to its limit
        },
        nearestEntity: match => (match(mob) ? mob : null),
    };
    // A short time limit so the test does not wait: the loop checks the clock each 500ms iteration.
    const started = Date.now();
    const result = await skills.avoidEnemies(bot, 12, 1);
    assert.equal(result, false, 'it did not reach 12 blocks from a chasing zombie');
    const message = bot.output;
    assert.match(message, /Could not get 12 away from the zombie in 1 seconds; it is 4\.0 away/, 'says how far off it is');
    assert.ok(Date.now() - started >= 900, 'it waited about its time limit');
});

// The timeout names the hostile that is nearest when time runs out, and its distance then, not one that was
// nearest earlier: a zombie the bot left behind is not what it failed to get away from.
test('avoidEnemies times out on the hostile that is nearest at the end', async () => {
    const zombie = { id: 1, name: 'zombie', type: 'hostile', position: new Vec3(4, 64, 0) };
    const skeleton = { id: 2, name: 'skeleton', type: 'hostile', position: new Vec3(0, 64, 30) };
    const bot = {
        username: 'Bot', output: '', interrupt_code: false, registry: minecraftData('1.21.6'),
        entity: { position: new Vec3(0, 64, 0) },
        entities: { 1: zombie, 2: skeleton },
        modes: { exists: () => true, isOn: () => false, pause() {}, unpause() {} },
        inventory: { items: () => [] },
        chat() {},
        pathfinder: {
            setMovements() {}, stop() {},
            // The bot gets clear of the zombie, and a skeleton comes up on the other side.
            setGoal() { zombie.position = new Vec3(11, 64, 0); skeleton.position = new Vec3(0, 64, 6); },
        },
        nearestEntity: match => [zombie, skeleton].filter(match)
            .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0] ?? null,
    };
    assert.equal(await skills.avoidEnemies(bot, 12, 0.4), false);
    assert.match(bot.output, /Could not get 12 away from the skeleton in 0.4 seconds; it is 6\.0 away/);
});

// A flight that is stopped ends where it is. With the enemy still near, that is not having got away.
test('avoidEnemies stopped with the enemy still near says so', async () => {
    const { bot } = botWithZombie();
    assert.equal(await skills.avoidEnemies(bot, 12), false);
    assert.match(bot.output, /Stopped before getting 12 away from the zombie; it is 8\.0 away/);
    assert.doesNotMatch(bot.output, /Moved 12 away/);
});

test('moveAway asked to flee passes on that it was stopped', async () => {
    const { bot } = botWithZombie();
    assert.equal(await skills.moveAway(bot, 30, true), false);
});

test('avoidEnemies stopped once the enemy is out of range has got away', async () => {
    const { bot } = botWithZombie();
    const setGoal = bot.pathfinder.setGoal;
    bot.pathfinder.setGoal = goal => { setGoal(goal); bot.entity.position = new Vec3(-10, 64, 0); };
    assert.equal(await skills.avoidEnemies(bot, 12), true);
    assert.match(bot.output, /Moved 12 away from enemies/);
});
