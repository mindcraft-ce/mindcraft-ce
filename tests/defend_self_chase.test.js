// defendSelf and the combat plugin share the pathfinder: the skill walks up to a mob, and the plugin chases and hits it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import pf from 'mineflayer-pathfinder';
import * as skills from '../src/agent/library/skills.js';
import { dies } from './helpers/deaths.js';

test('a mob knocked just out of reach that stays there is gone after and beaten', { timeout: 20000 }, async t => {
    // It stands where it is put, as one slowed, stuck or shooting does: knocked back, it doesn't come to the bot again.
    const zombie = { id: 901, name: 'zombie', type: 'hostile', isValid: true, position: new Vec3(3, 64, 0) };
    let hits = 0;
    const bot = {
        username: 'Bot', output: '', interrupt_code: false, registry: minecraftData('1.21.6'),
        entity: { position: new Vec3(0, 64, 0) }, entities: { 901: zombie },
        modes: { pause: () => {}, isOn: () => false }, inventory: { items: () => [] },
        nearestEntity: match => Object.values(bot.entities).find(match) ?? null,
        pathfinder: {
            goal: null, setMovements() {}, setGoal(goal) { this.goal = goal; },
            // Walks to just within the goal's range, and is done with the goal then.
            async goto(goal) { this.goal = goal; bot.entity.position = new Vec3(zombie.position.x - 3.7, 64, 0); this.goal = null; },
        },
        // As mineflayer-pvp: it sets out after a target it is newly given, and goes on with one it has.
        pvp: {
            target: undefined, followGoal: undefined,
            attack(target) {
                if (target === this.target) return;
                this.target = target;
                this.followGoal = new pf.goals.GoalFollow(target, 2);
                bot.pathfinder.setGoal(this.followGoal, true);
            },
            stop() { this.target = this.followGoal = undefined; },
        },
    };
    let staggered = 0; // the bot takes a moment after each hit before it follows on
    const ticking = setInterval(() => {
        const { target, followGoal } = bot.pvp;
        if (!target || !bot.entities[901] || Date.now() < staggered) return;
        if (followGoal && bot.pathfinder.goal === followGoal) bot.entity.position = new Vec3(target.position.x - 2.2, 64, 0);
        if (target.position.distanceTo(bot.entity.position) > 3.5) return;
        target.position = target.position.offset(2, 0, 0); // hit, and knocked back
        staggered = Date.now() + 700;
        if (++hits === 3) { dies(target); delete bot.entities[901]; }
    }, 50);
    const late = setTimeout(() => { bot.interrupt_code = true; }, 8000);
    t.after(() => { clearInterval(ticking); clearTimeout(late); });
    const won = await skills.defendSelf(bot, 12);
    assert.equal(won, true, `${hits} of 3 hits, then it stood ${zombie.position.distanceTo(bot.entity.position).toFixed(1)} blocks off`);
});
