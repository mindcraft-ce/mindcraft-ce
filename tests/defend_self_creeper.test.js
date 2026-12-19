// SPDX-License-Identifier: CC0-1.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import * as skills from '../src/agent/library/skills.js';
import { initModes } from '../src/agent/modes.js';

// A bot with only what defendSelf and the reflex touch, standing at the origin with these mobs around.
function botWith(mobs) {
    const attacked = [];
    const bot = {
        username: 'Bot', output: '', interrupt_code: false, registry: minecraftData('1.21.6'),
        entity: { position: new Vec3(0, 64, 0) },
        entities: {},
        modes: { pause: () => {}, isOn: () => false },
        inventory: { items: () => [] },
        pvp: { attack: mob => { attacked.push(mob.name); mobs.splice(mobs.indexOf(mob), 1); }, stop: () => {} },
        pathfinder: {
            setMovements: () => {}, goto: async () => {},
            // The pathfinder's answer, as one ask (getPathTo) and as the slices of a search (getPathFromTo).
            getPathTo: async () => ({ status: 'success', path: [] }),
            getPathFromTo: function* () { yield { result: { status: 'success', path: [] } }; },
        },
        nearestEntity(match) {
            return mobs.filter(match).sort((a, b) => a.position.distanceTo(this.entity.position) - b.position.distanceTo(this.entity.position))[0] ?? null;
        },
    };
    for (const [id, mob] of mobs.entries()) bot.entities[id] = mob;
    return { bot, attacked };
}
const mob = (name, x) => ({ name, type: 'hostile', position: new Vec3(x, 64, 0) });

test('defendSelf leaves a creeper alone and fights the other hostiles', async () => {
    const { bot, attacked } = botWith([mob('creeper', 7), mob('zombie', 3)]);
    assert.equal(await skills.defendSelf(bot, 8), true);
    assert.deepEqual(attacked, ['zombie']);
});

test('defendSelf with only a creeper near finds nothing to fight', async () => {
    const { bot, attacked } = botWith([mob('creeper', 1.5)]);
    assert.equal(await skills.defendSelf(bot, 8), false);
    assert.deepEqual(attacked, []);
});

test('the self-defense reflex retreats from a creeper with cowardice off', async () => {
    const { bot, attacked } = botWith([mob('creeper', 2)]);
    const started = [];
    const goals = [];
    let execution;
    bot.pathfinder.setGoal = goal => {
        goals.push(goal);
        bot.interrupt_code = true;
    };
    bot.pathfinder.stop = () => {};
    const agent = {
        bot, shut_up: true, isIdle: () => true,
        prompter: { getInitModes: () => null },
        actions: { currentActionLabel: '', runAction(label, action) {
            started.push(label);
            return execution = action().then(() => ({ message: '' }));
        } },
        self_prompter: { isActive: () => false },
    };
    initModes(agent);
    for (const name of Object.keys(bot.modes.getJson())) bot.modes.setOn(name, name === 'self_defense');
    await bot.modes.update();
    await execution;
    assert.deepEqual(started, ['mode:self_defense']);
    assert.deepEqual(attacked, []);
    assert.equal(goals.length, 1);
    assert.equal(goals[0].constructor.name, 'GoalInvert');
    assert.match(bot.modes.behavior_log, /Backing away/);
});

// A zombie that takes several hits, and a creeper that walks up once the fight has begun.
function fightWithCreeperArriving() {
    const zombie = mob('zombie', 3), creeper = mob('creeper', 12);
    const { bot, attacked } = botWith([zombie, creeper]);
    bot.pvp.attack = target => {
        attacked.push(target.name);
        creeper.position = new Vec3(3, 64, 1);
        if (attacked.length >= 3) bot.interrupt_code = true;
    };
    return { bot, attacked };
}

test('defendSelf stops fighting when a creeper comes close mid-fight', async () => {
    const { bot, attacked } = fightWithCreeperArriving();
    assert.equal(await skills.defendSelf(bot, 8), false);
    assert.deepEqual(attacked, ['zombie'], 'one round, then the creeper ends the fight');
    assert.match(bot.output, /creeper/);
});

test('the self-defense reflex backs away from a creeper that comes close during its fight', async () => {
    const { bot, attacked } = fightWithCreeperArriving();
    const started = [];
    const goals = [];
    let execution;
    bot.pathfinder.setGoal = goal => {
        goals.push(goal);
        bot.interrupt_code = true;
    };
    bot.pathfinder.stop = () => {};
    const agent = {
        bot, shut_up: true, isIdle: () => true,
        prompter: { getInitModes: () => null },
        actions: { currentActionLabel: '', runAction(label, action) {
            started.push(label);
            return execution = action().then(() => ({ message: '' }));
        } },
        self_prompter: { isActive: () => false },
    };
    initModes(agent);
    for (const name of Object.keys(bot.modes.getJson())) bot.modes.setOn(name, name === 'self_defense');
    bot.modes.unPauseAll();
    await bot.modes.update();
    await execution;
    assert.deepEqual(attacked, ['zombie']);
    bot.interrupt_code = false;
    await bot.modes.update();
    await execution;
    assert.deepEqual(started, ['mode:self_defense', 'mode:self_defense']);
    assert.deepEqual(attacked, ['zombie'], 'the creeper is not fought');
    assert.equal(goals.at(-1)?.constructor.name, 'GoalInvert');
    assert.match(bot.modes.behavior_log, /Backing away from a creeper/);
});

// The enemy defendSelf is given is fought first, but only while it is within the range the fight was given:
// self_defense answers what is near, and does not chase a mob that runs off out of a house or a base.
test('defendSelf lets a given enemy go once it runs off past the range', async () => {
    const zombie = { ...mob('zombie', 5), id: 0, isValid: true };
    const { bot, attacked } = botWith([zombie]);
    bot.pvp.attack = target => {
        attacked.push(target.name);
        if (attacked.length === 1) target.position = new Vec3(20, 64, 0); // hit once, it runs off 20 blocks
        else delete bot.entities[target.id]; // a chase that goes after it gets it in the end
    };
    assert.equal(await skills.defendSelf(bot, 8, 0, zombie), true);
    assert.deepEqual(attacked, ['zombie'], 'it was not chased to 20 blocks');
});
