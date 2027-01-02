import { AsyncLocalStorage } from 'node:async_hooks';
import * as skills from './library/skills.js';
import * as world from './library/world.js';
import * as mc from '../utils/mcdata.js';
import settings from './settings.js';
import convoManager from './conversation.js';
import { actOnCombat, TRAVEL } from './combat.js';
import { worldQueries } from './library/world_queries.js';
import { selfPrompterOf } from './self_prompting/points.js';
import { Facts } from '../utils/facts.js';

// What modes say goes to game chat at most once every 2 seconds, and the same line at most once every
// 30 seconds. Modes update every 300 ms and a reflex that keeps failing fires again on each update, while
// a server kicks a client for spam at about ten messages faster than one a second. The behavior log
// keeps every line.
const NARRATION_INTERVAL_MS = 2000;
const NARRATION_REPEAT_MS = 30000;
const narrationByAgent = new WeakMap();
// Decision-relevant local block probes go through world.js's provider, so fair play's sight rules apply.
const localBlock = (bot, pos) => worldQueries(bot).believedAt(bot, pos);

// What the modes say, told as `said` ({ message }) facts (src/utils/facts.js) to whoever listens, in the order said.
// Held here and not on the modes, which the model's code can reach.
const sayings = new WeakMap();

/**
 * Where an agent's modes tell what they say.
 * @param {object} modes - the agent's modes (`bot.modes`)
 * @returns {Facts}
 */
export function modeSayingsOf(modes) {
    let facts = sayings.get(modes);
    if (!facts) sayings.set(modes, facts = new Facts());
    return facts;
}

// The turn a mode is having: its `update`, and the action that starts in it, to its end.
const turns = new AsyncLocalStorage();
/** Runs `fn` as a turn of a mode's. */
export const inTurnOf = (mode, fn) => turns.run({ mode, spoke: false }, fn);
/** The mode's turn that the code running now is part of, as `{ mode, spoke }` (whether it said something in it), or null. */
export const turnOfMode = () => turns.getStore() ?? null;

export function say(agent, message) {
    const turn = turnOfMode();
    if (turn) turn.spoke = true;
    agent.bot.modes.behavior_log += message + '\n';
    modeSayingsOf(agent.bot.modes).tell('said', { message });
    agent.bot._last_say = message;
    if (agent.shut_up || !settings.narrate_behavior) return;
    const now = Date.now();
    let narration = narrationByAgent.get(agent);
    if (!narration) {
        narration = { lastSent: -Infinity, sentAt: new Map() };
        narrationByAgent.set(agent, narration);
    }
    if (now - narration.lastSent < NARRATION_INTERVAL_MS) return;
    for (const [line, sentAt] of narration.sentAt) {
        if (now - sentAt >= NARRATION_REPEAT_MS) narration.sentAt.delete(line);
    }
    if (narration.sentAt.has(message)) return;
    narration.lastSent = now;
    narration.sentAt.set(message, now);
    agent.openChat(message);
}

// An attack that has just won is left this long to end and pick up what was dropped, before a meal takes its place.
const FINISH_ATTACK_MS = 3000;
const VERY_LOW_HEALTH = 6;
const attacking = agent => agent.actions.currentActionLabel === 'action:attack';

/**
 * Whether nothing about keeps the bot from a meal, which is 1.6 s standing still with no weapon in hand.
 * @param {object} bot
 * @param {boolean} in_attack - whether the meal is taken out of an attack
 */
function safeToEat(bot, in_attack) {
    if (world.getNearestEntityWhere(bot, entity => mc.isHostile(entity), 3.5)) return false;
    // nor in an archer's sight, as an arrow costs more than a meal gives. but in an attack at very low health it eats all
    // the same: fighting on would be the end of it
    return !skills.archerInSight(bot, 24) || (in_attack && bot.health < VERY_LOW_HEALTH);
}

/**
 * Whether to eat to heal now. In an attack the meal comes due the moment the enemy falls, or with the meat of the animal the
 * bot was after, and stopping the attack there leaves the rest lying and the kill untold. So it waits a little, unless
 * health is very low.
 */
function timeToEat(mode, agent) {
    const bot = agent.bot;
    if (!skills.shouldEatToHeal(bot) || Date.now() - (mode.ate_at ?? 0) <= 6000 || !safeToEat(bot, attacking(agent))) {
        mode.meal_due_at = null;
        return false;
    }
    mode.meal_due_at ??= Date.now();
    return !attacking(agent) || bot.health < VERY_LOW_HEALTH || Date.now() - mode.meal_due_at >= FINISH_ATTACK_MS;
}

// a mode is a function that is called every tick to respond immediately to the world
// it has the following fields:
// on: whether 'update' is called every tick
// active: whether an action has been triggered by the mode and hasn't yet finished
// paused: whether the mode is paused by another action that overrides the behavior (eg followplayer implements its own self defense)
// update: the function that is called every tick (if on is true)
// when a mode is active, it will trigger an action to be performed but won't wait for it to return output

// the order of this list matters! first modes will be prioritized
// while update functions are async, they should *not* be awaited longer than ~100ms as it will block the update loop
// to perform longer actions, use the execute function which won't block the update loop
const modes_list = [
    {
        name: 'self_preservation',
        description: 'Respond to drowning, burning, and damage at low health, and get away from enemies the bot should not fight. Interrupts all actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        fall_blocks: ['sand', 'gravel', 'concrete_powder'], // includes matching substrings like 'sandstone' and 'red_sand'
        update: async function (agent) {
            const bot = agent.bot;
            skills.ownAir(bot);
            skills.rememberDeaths(bot);
            let block = localBlock(bot, bot.entity.position);
            let blockAbove = localBlock(bot, bot.entity.position.offset(0, 1, 0));
            if (!block) block = {name: 'air'}; // hacky fix when blocks are not loaded
            if (!blockAbove) blockAbove = {name: 'air'};
            // water is also every waterlogged block: a flooded cave is full of glow lichen, and a bot with its head in
            // one was taken to be in the air, by this mode and by swimToSurface, and drowned with nothing done about it
            const head_wet = skills.isWaterBlock(localBlock(bot, bot.entity.position.offset(0, 1.62, 0)));
            const above_wet = head_wet || skills.isWaterBlock(blockAbove);
            const air = bot.oxygenLevel;
            const idle = agent.isIdle();
            // the way back, for swimToSurface, when no air can be found from under water
            if (!above_wet && (bot.entity.onGround || bot.entity.isInWater)) bot.lastAirPlace = bot.entity.position.floored();
            // how little air is too little depends on the way back. under a roof, a bot that swam twelve blocks in
            // on 13 of its 20 has 5 left for the twelve blocks out (seen: drowned four blocks short of the air it
            // was making for). so the air must cover the distance to where the head was last out, at 1.5 blocks a
            // second with 2 seconds over. at least 8 as before, at most 16
            let low = 8;
            if (above_wet && !idle && air !== undefined && air < 16 && bot.lastAirPlace) {
                const back = bot.lastAirPlace.distanceTo(bot.entity.position);
                if (back > 6 && !skills.waterOpensAbove(bot)) low = Math.min(16, Math.max(8, Math.ceil((back / 1.5 + 2) / 0.75)));
            }
            // (z1) and under open water it depends on how deep the bot is. A bot hunting fish twenty blocks down, with
            // the surface straight above it, was pulled out at 8 as if it were one block under: it drowned on the
            // way up. The air must cover the climb, at 1.8 blocks a second with 2 seconds over
            if (above_wet && air !== undefined && air < 16 && low === 8) {
                const depth = skills.waterDepthAbove(bot);
                if (depth > 5) low = Math.min(16, Math.max(8, Math.ceil((depth / 1.8 + 2) / 0.75)));
            }
            if (above_wet && air !== undefined && air < low && bot.surfacing && Date.now() - bot.surfacing < 6000) {
                // the action is swimming to air itself. cutting in would only end it, and whoever gave the command
                // gives it again, which ends this mode's swim in turn: the two took turns and the bot drowned
            }
            else if (above_wet && air !== undefined && air >= 5 && bot.targetDigBlock && bot._digEndTime && bot._digEndTime - Date.now() <= 2000) {
                // a dig within 2s of finishing: let it finish before pulling out to breathe, as long as air >= 5
            }
            else if (above_wet && air !== undefined && (air < low || (idle && head_wet && air < 14))) {
                // whatever the current action is doing under water, it is about to drown the bot.
                // with no action running there is nothing to lose by going sooner: floating up has not got the head
                // out in five seconds, so there is a roof over it and the air has to be looked for
                say(agent, 'I\'m running out of air!');
                if (!idle && air < low) skills.nearlyDrowned(bot);
                void execute(this, agent, async () => {
                    const surfaced = await skills.swimToSurface(bot);
                    // nothing else to do: get out of the water, so the next thing does not start from in it
                    if (surfaced && idle && bot.entity.isInWater && !bot.interrupt_code) await skills.swimToShore(bot);
                });
            }
            else if (above_wet) {
                // does not call execute so does not interrupt other actions
                // not during a dig: it would lift the bot off the bottom, and off the ground a dig takes five times as long
                // (z1) nor during an attack: it is under water because what it is after is, and it has the keys itself
                if (!bot.pathfinder?.goal && !bot.targetDigBlock && agent.actions.currentActionLabel !== 'action:attack') {
                    bot.setControlState('jump', true);
                }
            }
            else if (this.fall_blocks.some(name => blockAbove.name.includes(name))) {
                void execute(this, agent, async () => {
                    await skills.moveAway(bot, 2);
                });
            }
            else if (block.name === 'lava' || block.name === 'fire' ||
                blockAbove.name === 'lava' || blockAbove.name === 'fire') {
                say(agent, 'I\'m on fire!');
                // if you have a water bucket, use it
                let waterBucket = bot.inventory.findInventoryItem('water_bucket');
                if (waterBucket) {
                    void execute(this, agent, async () => {
                        let success = await skills.placeBlock(bot, 'water_bucket', block.position.x, block.position.y, block.position.z);
                        if (success) say(agent, 'Placed some water, ahhhh that\'s better!');
                    });
                }
                else {
                    void execute(this, agent, async () => {
                        // out of the lava first, by the controls: a path to water twenty blocks off takes longer
                        // to find than lava leaves, and the nearest water may be lying on the lava
                        if (block.name === 'lava' || blockAbove.name === 'lava') await skills.escapeLava(bot);
                        let waterBucket = bot.inventory.findInventoryItem('water_bucket');
                        if (waterBucket) {
                            let success = await skills.placeBlock(bot, 'water_bucket', block.position.x, block.position.y, block.position.z);
                            if (success) say(agent, 'Placed some water, ahhhh that\'s better!');
                            return;
                        }
                        // water to put the fire out in, but not water that lies on lava or beside it: a pool where
                        // the two meet is where the bot caught fire, and going back into it killed it
                        const lavaNear = (position) => {
                            for (let dx = -2; dx <= 2; dx++) for (let dy = -3; dy <= 1; dy++) for (let dz = -2; dz <= 2; dz++)
                                if (localBlock(bot, position.offset(dx, dy, dz))?.name === 'lava') return true;
                            return false;
                        };
                        let nearestWater = world.getNearestBlocks(bot, ['water'], 20, 400).find(water => !lavaNear(water.position));
                        if (nearestWater) {
                            const pos = nearestWater.position;
                            let success = await skills.goToPosition(bot, pos.x, pos.y, pos.z, 0.2);
                            if (success) say(agent, 'Found some water, ahhhh that\'s better!');
                            return;
                        }
                        await skills.moveAway(bot, 5);
                    });
                }
            }
            else if (!skills.isFleeing(bot) && Date.now() - bot.lastDamageTime < 3000 && (bot.health < 5 || bot.lastDamageTaken >= bot.health)
                && !bot.in_duel && !bot.shielding_creeper && !skills.isSheltered(bot) && !bot.towering
                && !(bot.no_break && skills.archerInSight(bot, 8))
                && !(TRAVEL.includes(agent.actions.currentActionLabel) && skills.nowhereToHide(bot))) { // (y2a) nor off a pillar it is building to get out of reach: a bot hit on its last jump up walked off the top into the pack. Nor out of a rush at an archer that attackEntity has chosen to see through. Nor off its way somewhere when it is shot at and there is nowhere to hide: it stood on its bridge and burned
                // (from m5c) not out of a fight with archers behind a shield, mid-creeper-block, or already walled in
                say(agent, 'I\'m dying!');
                void execute(this, agent, async () => {
                    await skills.moveAway(bot, 20, true);
                });
            }
            else if (timeToEat(this, agent)) {
                // hurt, and not full enough for health to come back: eat at once, whatever is wasted. The
                // auto-eat waits for hunger to fall to where no food is lost, which is too late in a fight
                this.ate_at = Date.now();
                const in_attack = attacking(agent);
                say(agent, 'Hurt. Eating to heal.');
                void execute(this, agent, async () => {
                    await skills.eatToHeal(bot, () => safeToEat(bot, in_attack));
                });
            }
            else if (await actOnCombat(this, agent)) {
                // (z1) getting away from an enemy: see combat.js
            }
            else if (agent.isIdle()) {
                bot.clearControlStates(); // clear jump if not in danger or doing anything else
            }
        }
    },
    {
        name: 'unstuck',
        description: 'Attempt to get unstuck when in the same place for a while. Interrupts some actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        max_stuck_time: 20,
        update: function (agent) {
            const bot = agent.bot;
            // (y2a) nor when walled in with mobs about: after 20 s in its shelter the bot dug itself out into the arrows
            if (agent.isIdle() || !agent.actions.executing || agent.actions.handlesStuck) return;
            const sheltered = skills.isSheltered(bot);
            if (sheltered && world.getNearestEntityWhere(bot, entity => mc.isHostile(entity), 16)) {
                agent.actions.progress?.reset?.();
                return;
            }
            // These actions handle their own stuck detection without teleporting.
            if (['action:walkToCoordinates', 'action:observeFrom'].includes(agent.actions.currentActionLabel)) return;
            agent.actions.progress?.observe(bot);
            if (!agent.actions.progress || agent.actions.progress.healthy(this.max_stuck_time*1000)) return;
            say(agent, 'I\'m stuck!');
            execute(this, agent, async () => {
                await skills.moveAway(bot, 3);
                say(agent, 'Trying another approach.');
            }, 0.25).catch(error => console.warn('Recovery failed:', error.message));
        }
    },
    {
        name: 'cowardice',
        description: 'Run away from enemies. Interrupts all actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        update: async function (agent) {
            const enemy = world.getNearestEntityWhere(agent.bot, entity => mc.isHostile(entity), 16);
            if (enemy && (agent.bot.entity.position.distanceTo(enemy.position) < 6 || Date.now() - agent.bot.lastDamageTime < 3000 || await world.isClearPath(agent.bot, enemy))) { // close or just hurt counts without a clear way: an archer behind a low wall, a spider coming over one
                say(agent, `Aaa! A ${enemy.name.replace("_", " ")}!`);
                void execute(this, agent, async () => {
                    await skills.avoidEnemies(agent.bot, 24);
                });
            }
        }
    },
    {
        // (z1) the defence: fights what comes near, and goes no further. See combat.js, and tick_reflexes/
        name: 'self_defense',
        description: 'Defend against enemies: fight those that come within 8 blocks, shoot what is in sight, block with a shield. Does not go further after them. Interrupts all actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        update: async function (agent) {
            await actOnCombat(this, agent);
        }
    },
    {
        name: 'aggression',
        description: 'Go after nearby enemies and attack them. Interrupts all actions.',
        interrupts: ['all'],
        on: false,
        active: false,
        update: async function (agent) {
            await actOnCombat(this, agent);
        }
    },
    {
        name: 'hunting',
        description: 'Hunt nearby animals when idle.',
        interrupts: [],
        on: true,
        active: false,
        update: async function (agent) {
            const huntable = world.getNearestEntityWhere(agent.bot, entity => mc.isHuntable(entity), 8);
            if (huntable && await world.isClearPath(agent.bot, huntable)) {
                void execute(this, agent, async () => {
                    say(agent, `Hunting ${huntable.name}!`);
                    await skills.attackEntity(agent.bot, huntable);
                });
            }
        }
    },
    {
        name: 'item_collecting',
        description: 'Collect nearby items when idle.',
        interrupts: [],
        on: true,
        active: false,

        wait: 2, // number of seconds to wait after noticing an item to pick it up
        prev_item: null,
        noticed_at: -1,
        update: async function (agent) {
            // the rule is skills.itemToCollect, which following uses too
            if (await skills.itemToCollect(agent.bot, this, this.wait)) {
                say(agent, `Picking up item!`);
                void execute(this, agent, async () => {
                    await skills.pickupNearbyItems(agent.bot);
                });
            }
        }
    },
    {
        name: 'torch_placing',
        description: 'Place torches when idle and there are no torches nearby.',
        interrupts: [],
        on: true,
        active: false,
        cooldown: 5,
        last_place: Date.now(),
        update: function (agent) {
            if (world.shouldPlaceTorch(agent.bot)) {
                if (Date.now() - this.last_place < this.cooldown * 1000) return;
                void execute(this, agent, async () => {
                    await skills.placeTorchHere(agent.bot);
                });
                this.last_place = Date.now();
            }
        }
    },
    {
        name: 'elbow_room',
        description: 'Move away from nearby players when idle.',
        interrupts: [],
        on: true,
        active: false,
        distance: 0.5,
        tries: 0,        // moves made since the bot last had room
        rests: 0,        // times it has given up in a row
        rest_until: 0,
        clear_since: 0,
        update: function (agent) {
            const bot = agent.bot, now = Date.now();
            const player = world.getNearestEntityWhere(bot, entity => entity.type === 'player', this.distance);
            if (!player) {
                // room for five seconds: the moves worked
                if (!this.clear_since) this.clear_since = now;
                else if (now - this.clear_since > 5000) { this.tries = 0; this.rests = 0; }
                return;
            }
            this.clear_since = 0;
            if (now < this.rest_until) return;
            if (this.tries >= 3) {
                // three moves and still no room: something keeps putting them back together, running water or a
                // hole with no way out. It stays as it is for a while, longer each time, and other modes get a turn
                this.tries = 0;
                this.rest_until = now + Math.min(300000, 30000 * 2 ** this.rests++);
                return;
            }
            this.tries++;
            void execute(this, agent, async () => {
                // wait a random amount of time to avoid identical movements with other bots. Of two, the one
                // whose name comes later waits a second more, so that one of them has moved before the other looks
                const wait_time = Math.random() * 1000 + (agent.name > (player.username ?? '') ? 1000 : 0);
                await new Promise(resolve => setTimeout(resolve, wait_time));
                if (player.position.distanceTo(bot.entity.position) < this.distance) {
                    // away from everyone close by, not into the next one
                    const crowd = world.getNearbyEntities(bot, 2).filter(entity => entity.type === 'player' && entity !== bot.entity
                        && entity !== player && entity.position.distanceTo(bot.entity.position) < 2);
                    await skills.moveAwayFromEntity(bot, player, this.distance, crowd);
                }
            });
        }
    },
    {
        name: 'door_closing',
        description: 'Shut doors, gates and trapdoors behind you after going through them, and go shut ones left open within 10 blocks when idle.',
        interrupts: ['all'], // it interrupts nothing: a door is shut in passing, with one packet, while the action goes on
        on: true,
        active: false,
        last: 0,
        last_look: 0,
        tried: new Map(),
        update: function (agent) {
            const bot = agent.bot;
            if (!skills.watchDoors(bot)) return;
            const use = (block) => {
                try { bot._activateBlock(block)?.catch?.(() => {}); } catch (err) { /* refused or gone */ }
            };
            const now = Date.now();
            if (now - this.last < 200) return;
            this.last = now;
            const me = bot.entity.position;
            // how far something is from the middle of a doorway, on the level, and whether it is at its height
            const flat = (position, door) => Math.hypot(position.x - door.x - 0.5, position.z - door.z - 0.5);
            const level = (position, door) => Math.abs(position.y - door.y) < 2;
            const inCell = (position, door) => position.y < door.y + 0.9 && position.y + 1.8 > door.y + 0.1;
            const occupied = (door) => worldQueries(bot).entities(bot).some(entity => entity !== bot.entity && entity.position
                && ['player', 'mob', 'hostile', 'animal', 'passive'].includes(entity.type) && flat(entity.position, door) < 0.9 && level(entity.position, door));
            // what the bot opened is put back as it was, once the bot is through it
            for (const [key, door] of bot.doors_used) {
                const block = localBlock(bot, door.position);
                const open = block && skills.closable(block) ? block.getProperties().open : undefined;
                // as it was again, and done with: but not before it has been seen changed, since the server's word
                // that it opened comes a moment after the bot's use of it
                if (open !== undefined && open !== door.open) door.changed = true;
                const restored = open === door.open && (door.changed || now - door.at > 2000);
                if (open === undefined || restored || now - door.at > 60000 || door.tries >= 3) { bot.doors_used.delete(key); continue; }
                if (open === door.open) continue;
                // through it: seen in the doorway, or now on the other side of it from where it was opened. A bot at
                // a sprint is in a doorway for less time than passes between two looks
                // a trapdoor is gone through up or down: in it is the bot's body across its cell
                const trap = skills.isTrapdoor(block);
                const here = flat(me, door.position) < 0.8 && (trap ? inCell(me, door.position) : level(me, door.position));
                const side = trap ? (me.y + 0.9 - door.position.y - 0.5) * door.from.y
                    : (me.x - door.position.x - 0.5) * door.from.x + (me.z - door.position.z - 0.5) * door.from.z;
                // a bot on the ladder under a trapdoor has its head in the trapdoor's cell long before it is through
                if ((here && !trap) || side < 0) door.entered = true;
                if (here) continue;
                // not gone through yet: it is left open for the walk that opened it, for a while
                if (!door.entered && now - door.at < 8000) continue;
                if ((!trap && flat(me, door.position) < 1.1) || me.distanceTo(door.position.offset(0.5, 0.5, 0.5)) > 4.5 || now - door.sent < 600) continue;
                if (occupied(door.position)) continue;
                door.sent = now;
                door.tries++;
                use(block);
            }
            // and, with nothing else to do, a door, gate or trapdoor someone left standing open within reach is shut
            if (!agent.isIdle() || now - this.last_look < 2000) return;
            this.last_look = now;
            const doors = world.getNearestBlocksWhere(bot, block => skills.closable(block), 10, 32);
            for (const block of doors) {
                const position = block.position;
                const key = position.toString();
                if (!block || bot.doors_used.has(key) || now - (this.tried.get(key) ?? 0) < 10000) continue;
                const properties = block.getProperties(), trap = skills.isTrapdoor(block), door = block.name.endsWith('_door');
                if (door && properties.half !== 'lower') continue;
                // a door's frame says whether it stands open (see skills.standsOpen): a gate's or a trapdoor's own word is taken
                if (door ? !skills.standsOpen(bot, block) : properties.open !== true) continue;
                if (trap ? flat(me, position) < 0.8 && inCell(me, position) : flat(me, position) < 1.1) continue;
                if (occupied(position)) continue;
                // within reach it is shut from where the bot stands: further off, the bot walks over to it first
                if (me.distanceTo(position.offset(0.5, 0.5, 0.5)) <= 4) {
                    this.tried.set(key, now);
                    use(block);
                    return;
                }
                this.tried.set(key, now + 50000); // a walk that fails is not tried again for a minute
                void execute(this, agent, async () => {
                    await skills.goToPosition(bot, position.x, position.y, position.z, 3);
                    const there = localBlock(bot, position);
                    if (bot.interrupt_code || !there || !skills.closable(there) || there.getProperties().open !== true) return;
                    if (bot.entity.position.distanceTo(position.offset(0.5, 0.5, 0.5)) > 4.5 || occupied(position)) return;
                    try { await bot._activateBlock(there); } catch (err) { /* action interrupted or gone */ }
                });
                return;
            }
        }
    },
    {
        name: 'idle_staring',
        description: 'Animation to look around at entities when idle, besides endermen.',
        interrupts: [],
        on: true,
        active: false,

        staring: false,
        last_entity: null,
        next_change: 0,
        update: function (agent) {
            const entity = world.getNearestEntityWhere(agent.bot, () => true, 10);
            let entity_in_view = entity && entity.position.distanceTo(agent.bot.entity.position) < 10 && entity.name !== 'enderman';
            if (entity_in_view && entity !== this.last_entity) {
                this.staring = true;
                this.last_entity = entity;
                this.next_change = Date.now() + Math.random() * 1000 + 4000;
            }
            if (entity_in_view && this.staring) {
                let isbaby = entity.type !== 'player' && !!mc.metadataField(entity, 'baby');
                let height = isbaby ? entity.height/2 : entity.height;
                try { agent.bot.lookAt(entity.position.offset(0, height, 0))?.catch?.(() => {}); } catch (err) { /* gone */ }
            }
            if (!entity_in_view)
                this.last_entity = null;
            if (Date.now() > this.next_change) {
                // look in random direction
                this.staring = Math.random() < 0.3;
                if (!this.staring) {
                    const yaw = Math.random() * Math.PI * 2;
                    const pitch = (Math.random() * Math.PI/2) - Math.PI/4;
                    agent.bot.look(yaw, pitch, false);
                }
                this.next_change = Date.now() + Math.random() * 10000 + 2000;
            }
        }
    },
    {
        name: 'cheat',
        description: 'Use cheats to instantly place blocks and teleport.',
        interrupts: [],
        on: false,
        active: false,
        update: function (agent) { /* do nothing */ }
    }
];

// Whether the bot is dead, or respawning with no health yet. A dead bot has nothing for a mode to answer:
// the danger that killed it is gone, and an action started now would only run once it respawns.
function isDead(bot) {
    return bot.isAlive === false || bot.health <= 0;
}

export async function execute(mode, agent, func, timeout=-1) {
    // A mode's update may have been waiting on something when the bot died.
    if (isDead(agent.bot)) return;
    if (selfPrompterOf(agent).isActive())
        selfPrompterOf(agent).stopLoop();
    let interrupted_action = agent.actions.currentActionLabel;
    // a mode ranked above the one a waiting command waits on goes ahead of that command (see ModeController.update)
    const waiting_on = agent.actions.waitingOn;
    const cutIn = !!waiting_on && rankOf(mode.name) < rankOf(waiting_on);
    mode.active = true;
    let code_return;
    try {
        code_return = await agent.actions.runAction(`mode:${mode.name}`, async () => {
            await func();
        }, { timeout, cutIn });
    } finally {
        // A mode that throws must not stay marked active, or the controller never
        // runs it again and the bot sits idle while the mode believes it is busy.
        mode.active = false;
    }
    console.log(`Mode ${mode.name} finished executing, code_return: ${code_return.message}`);

    let should_reprompt = 
        interrupted_action && // it interrupted a previous action
        !agent.actions.resume_func && // there is no resume function
        !selfPrompterOf(agent).isActive() && // self prompting is not on
        !agent.actions.waitingToStart && // no command is waiting to take over: the model has already chosen what comes next
        (!code_return.interrupted || code_return.timedout); // this mode action was not interrupted by something else (its own timeout does not count)

    if (should_reprompt) {
        // auto prompt to respond to the interruption
        // in a conversation where the other bot hasn't said a word yet, there is no last sender
        let role = (convoManager.inConversation() ? agent.last_sender : null) ?? 'system';
        let logs = agent.bot.modes.flushBehaviorLog();
        // Not waited for, so the modes go on meanwhile.
        Promise.resolve(agent.handleMessage(role, `(AUTO MESSAGE)Your previous action '${interrupted_action}' was interrupted by ${mode.name}.
        Your behavior log: ${logs}\nRespond accordingly.`)).catch(error => console.error(`Failed to prompt after ${mode.name}:`, error));
    }
}

let _agent = null;
// Null-prototype map: names like "constructor" or "__proto__" are not modes, whatever the caller sends.
const modes_map = Object.create(null);
for (let mode of modes_list) {
    modes_map[mode.name] = mode;
}
// Where a mode stands in modes_list: lower is first, and goes before the others. Unknown names rank last.
function rankOf(mode_name) {
    const rank = modes_list.findIndex(mode => mode.name === mode_name);
    return rank < 0 ? modes_list.length : rank;
}
function modeOf(mode_name) {
    if (typeof mode_name !== 'string' || !Object.hasOwn(modes_map, mode_name))
        throw new Error(`Unknown mode "${mode_name}".`);
    return modes_map[mode_name];
}

class ModeController {
    /*
    SECURITY WARNING:
    ModesController must be reference isolated. Do not store references to external objects like `agent`.
    This object is accessible by LLM generated code, so any stored references are also accessible.
    This can be used to expose sensitive information by malicious prompters.
    */
    constructor() {
        this.behavior_log = '';
        this.round = 0;
    }

    exists(mode_name) {
        return typeof mode_name === 'string' && Object.hasOwn(modes_map, mode_name);
    }

    setOn(mode_name, on) {
        modeOf(mode_name).on = Boolean(on);
    }

    isOn(mode_name) {
        return modeOf(mode_name).on;
    }

    isPaused(mode_name) {
        return this.exists(mode_name) && !!modes_map[mode_name].paused;
    }

    pause(mode_name) {
        modeOf(mode_name).paused = true;
    }

    unpause(mode_name) {
        const mode = modeOf(mode_name);
        //if  unpause func is defined and mode is currently paused
        if (mode.unpause && mode.paused) {
            mode.unpause();
        }
        mode.paused = false;
    }

    unPauseAll() {
        for (let mode of modes_list) {
            if (mode.paused) console.log(`Unpausing mode ${mode.name}`);
            this.unpause(mode.name);
        }
    }

    getMiniDocs() { // no descriptions
        let res = 'Agent Modes:';
        for (let mode of modes_list) {
            let on = mode.on ? 'ON' : 'OFF';
            res += `\n- ${mode.name}(${on})`;
        }
        return res;
    }

    // every mode as data, for the MindServer page
    getList() {
        return modes_list.map(mode => ({ name: mode.name, description: mode.description, on: !!mode.on }));
    }

    getDocs() {
        let res = 'Agent Modes:';
        for (let mode of modes_list) {
            let on = mode.on ? 'ON' : 'OFF';
            res += `\n- ${mode.name}(${on}): ${mode.description}`;
        }
        return res;
    }

    async update() {
        if (isDead(_agent.bot)) return;
        // an action is about to take over. a mode that started now would stand in line behind it and interrupt it
        // the moment it began, before it has a name, so the model would not be told. it can interrupt it once it runs.
        // A command that waits for a mode's action to finish holds back only that mode and the ones ranked below it:
        // the ones above (drowning, lava, low health) still run, as they do during that mode's action, and go
        // ahead of the command
        const waiting_on = _agent.actions?.waitingOn ?? null;
        if (_agent.actions?.waitingToStart && waiting_on === null) return;
        if (_agent.isIdle()) {
            this.unPauseAll();
        }
        this.round = (this.round ?? 0) + 1;
        for (let mode of modes_list) {
            if (waiting_on !== null && rankOf(mode.name) >= rankOf(waiting_on)) break;
            let interruptible = mode.interrupts.some(i => i === 'all') || mode.interrupts.some(i => i === _agent.actions.currentActionLabel);
            if (mode.on && !mode.paused && !mode.active && (_agent.isIdle() || interruptible)) {
                // a mode that throws is passed over this time: the ones after it still run
                try {
                    await inTurnOf(mode.name, () => mode.update(_agent));
                } catch (err) {
                    console.error(`Error in mode ${mode.name}:`, err);
                }
            }
            if (mode.active) break;
        }
    }

    flushBehaviorLog() {
        const log = this.behavior_log;
        this.behavior_log = '';
        return log;
    }

    getJson() {
        let res = {};
        for (let mode of modes_list) {
            res[mode.name] = mode.on;
        }
        return res;
    }

    loadJson(json) {
        if (!json || typeof json !== 'object') return;
        for (let mode of modes_list) {
            if (Object.hasOwn(json, mode.name) && json[mode.name] != undefined) {
                mode.on = Boolean(json[mode.name]);
            }
        }
    }
}

/**
 * In cheat or creative mode the bot can place blocks it doesn't have. With restrict_to_inventory it places
 * only what it carries, as in survival. A profile can set it for one bot.
 */
export function limitToInventory(agent) {
    agent.bot.restrict_to_inventory = Boolean(agent.prompter.profile?.restrict_to_inventory ?? settings.restrict_to_inventory ?? false);
}

export function initModes(agent) {
    _agent = agent;
    // the mode controller is added to the bot object so it is accessible from anywhere the bot is used
    agent.bot.modes = new ModeController();
    limitToInventory(agent);
    let modes_json = agent.prompter.getInitModes();
    if (modes_json) {
        agent.bot.modes.loadJson(modes_json);
    }
}
