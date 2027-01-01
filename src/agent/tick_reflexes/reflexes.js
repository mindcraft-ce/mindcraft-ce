// What the bot does by reflex, on the physics tick, whatever else is moving it: it is not carried into lava, it
// does not let go of an edge over a drop, it bats a ghast's fireball back, and it hits a phantom that swoops at
// it. They run from the one tick loop
// (src/utils/tick.js), which says how cheap anything here has to be.
//
// Each watch is the module's (index.js), through its context: `ctx.own` for a tick handler, `ctx.listen` for the
// bot's events. What is in the hand is learned where the hand is used, in the bands of the body's pipelines
// (src/agent/body/points.js), and no method of the bot is replaced.
import { Vec3 } from 'vec3';
import { onTick } from '../../utils/tick.js';
import { worldQueries } from '../library/world_queries.js';
import { getNearbyEntities } from '../library/world.js';
import { isHostile, metadataField } from '../library/mobs.js';
import { onActionCleanup } from '../action_context.js';
import { holdHand, itemInUse, noteItemUse, noteItemRelease } from '../hand.js';
import { Refusal } from '../framework/index.js';
import { ACTIVATE_ITEM, CONSUME, DEACTIVATE_ITEM, EAT } from '../body/points.js';

// Every entity and local block lookup goes through the fair-play provider, like the modes and skills do.
const knownEntities = bot => worldQueries(bot).entities(bot);
const localBlock = (bot, pos) => (worldQueries(bot).believedAt ?? worldQueries(bot).blockAt)(bot, pos);

/**
 * Starts the reflexes for an agent's bot, as the module's setup (index.js). They stop when the module is taken off
 * the agent.
 * @param {object} ctx - the module's context
 * @param {object} bot - from initBot, with the tick loop started
 */
export function startReflexes(ctx, bot) {
    if (!bot.tick_handlers) throw new Error('The tick reflexes need the tick loop from initBot (startTickPhase).');
    const shield = { raising: false, mine: false, offHand: false };
    keepHand(ctx, bot, shield);
    waitWithMeals(ctx, bot);
    watchFireballs(ctx, bot);
    watchSwoopers(ctx, bot);
    watchProjectiles(ctx, bot, shield);
    watchHazards(ctx, bot);
    watchHollows(ctx, bot);
}

// (z1) A reflex belongs to a mode, and is off when the mode is: the ones that answer an enemy (a fireball batted
// back, a phantom hit, the shield raised) to self_defense, the ones that keep the bot out of harm's way (lava, an
// edge, a hollow block) to self_preservation. A mode that is only paused still has its reflexes: a fight pauses
// the modes to keep them from cutting in on it, not to drop its guard. Before the modes exist they are on.
function reflexOn(bot, mode) {
    if (!bot.modes) return true;
    try { return bot.modes.isOn(mode); } catch (err) { return false; }
}

// Reflexes an action can pause by name, as it pauses a mode: one that stands the bot in a hollow block on purpose
// pauses 'hollow_blocks'. The pause lasts until the action ends (or until unpauseReflex), so an action that is
// stopped can not leave a reflex off.
const PAUSABLE = ['hollow_blocks'];
const pausedReflexes = new WeakMap(); // bot -> Set of paused reflex names
function reflexNamed(name) {
    if (!PAUSABLE.includes(name)) throw new Error(`Unknown reflex "${name}".`);
    return name;
}

/** Pauses a reflex for the action that is running, or until unpauseReflex when no action is. */
export function pauseReflex(bot, name) {
    reflexNamed(name);
    let paused = pausedReflexes.get(bot);
    if (!paused) pausedReflexes.set(bot, paused = new Set());
    paused.add(name);
    onActionCleanup(bot, () => unpauseReflex(bot, name));
}

export function unpauseReflex(bot, name) {
    pausedReflexes.get(bot)?.delete(reflexNamed(name));
}

function reflexPaused(bot, name) {
    return pausedReflexes.get(bot)?.has(name) ?? false;
}

// (x1b) Out of a hollow block. A composter, a cauldron and a hopper are open boxes: a bot that walks or falls on
// to one is inside it, on a floor a little above its bottom, with walls it can not walk through. The pathfinder
// plans paths over them, and climbs out of one as the next step of its path, so while it is walking a path the
// reflex leaves the bot to it. Otherwise (the bot knocked or dropped into one, started in one, or left standing in
// one) it jumps and walks out over the side that is open, whatever else is steering it, unless the action that is
// running has paused it.
// Nearly always this returns at its first test: one block type looked up a tick.
const HOLLOW = ['composter', 'cauldron', 'water_cauldron', 'lava_cauldron', 'powder_snow_cauldron', 'hopper'];
const HOLLOW_SET = new Set(HOLLOW);
function watchHollows(ctx, bot) {
    let way_out = null; // { x, z } the cell it is leaving by, while it is getting out
    const cell = new Vec3(0, 0, 0);
    const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    // Whatever stops it steering, it lets go of the keys it was holding, or the next action walks with them down.
    const letGo = () => {
        if (!way_out) return;
        way_out = null;
        bot.setControlState('jump', false);
        bot.setControlState('forward', false);
    };
    ctx.own(letGo); // taken off the agent half way out, too
    ctx.own(onTick(bot, 'hollow blocks', () => {
        if (!reflexOn(bot, 'self_preservation') || reflexPaused(bot, 'hollow_blocks')) return letGo();
        const entity = bot.entity;
        if (!entity) return letGo();
        const pos = entity.position;
        cell.set(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
        const here = localBlock(bot, cell);
        if (!here || !HOLLOW_SET.has(here.name)) return letGo();
        if (bot.game?.gameMode === 'creative' || bot.game?.gameMode === 'spectator') return letGo();
        // The pathfinder ran first this tick and has set the keys for its own step: they stay as it left them.
        if (bot.pathfinder?.isMoving()) { way_out = null; return; }
        if (!way_out) {
            // a side with room over it for the bot, and nothing bad to come down in
            const free = (x, y, z) => { const block = localBlock(bot, new Vec3(x, y, z)); return !!block && block.boundingBox !== 'block'; };
            const bad = (x, y, z) => { const name = localBlock(bot, new Vec3(x, y, z))?.name; return name === 'lava' || name === 'fire' || HOLLOW.includes(name); };
            const side = SIDES.find(([dx, dz]) => free(cell.x + dx, cell.y + 1, cell.z + dz) && free(cell.x + dx, cell.y + 2, cell.z + dz) && free(cell.x, cell.y + 2, cell.z) &&
                !bad(cell.x + dx, cell.y, cell.z + dz) && !bad(cell.x + dx, cell.y - 1, cell.z + dz));
            if (!side) return;
            way_out = { x: cell.x + side[0] + 0.5, z: cell.z + side[1] + 0.5 };
        }
        // the yaw that faces the way out: mineflayer's 0 looks toward -z, and it turns to the left
        bot.look(Math.atan2(pos.x - way_out.x, pos.z - way_out.z), 0, true);
        bot.setControlState('sneak', false);
        bot.setControlState('sprint', false);
        bot.setControlState('back', false);
        bot.setControlState('jump', true);
        bot.setControlState('forward', true);
    }));
}

// A ghast's fireball that is hit flies off the way the one who hit it is looking: a player bats it back at the
// ghast. The bot does the same, whatever else it is doing.
//
// (y1a) What was wrong with this before, from the log of bots killed on a bridge (results/y1a_dbg1):
//   - The server sends where a fireball is about twice a second, and mineflayer does not move it in between. The
//     bot saw one stand 12 blocks off for half a second, then 6 blocks off, then it blew up in its face: "within
//     reach" was seen for one fireball in three. So where the fireball is now is worked out here, every tick, from
//     how a fireball flies (it gains 0.1 a tick and keeps 0.95 of its speed), and put right at each word from the server.
//   - It ran before the pathfinder, which set the walking keys and its own look again in the same tick. It now runs
//     after, and the pathfinder is told to hold for as long as a fireball is being dealt with.
//   - It looked at the fireball, which comes at the bot's middle, so from the eyes the look was down, and a fireball
//     that was hit went into the ground at the bot's feet. It now looks at the ghast, which is where the fireball
//     should go, and looks a tick before it swings: the server takes the look it was last sent.
//   - A swing the server finds out of reach costs nothing, so the bot swings on every tick from a little before
//     the fireball can be in reach until it is gone. Being a tick or two wrong about where it is does not matter.
function watchFireballs(ctx, bot) {
    const balls = new Map(); // entity id -> what is known of it
    const REACT = 9.5; // blocks from the eyes, as worked out, at which the bot stops and turns to the ghast
    const SWING = 8.5; // and from which it swings
    ctx.listen(bot, 'entitySpawn', (entity) => {
        if (entity?.name !== 'fireball' || !bot.entity) return;
        const from = entity.position.clone();
        // who shot it: the ghast nearest to where it appeared
        let shooter = null, nearest = 10;
        for (const other of knownEntities(bot)) {
            if (other.name !== 'ghast') continue;
            const distance = other.position.offset(0, 2, 0).distanceTo(from);
            if (distance < nearest) { shooter = other; nearest = distance; }
        }
        balls.set(entity.id, { entity, from, seen: from.clone(), at: from.clone(), dir: null, speed: 0.1, shooter, looked: 0, swung: false, server: Infinity, done: false, began: 0 });
    });
    ctx.listen(bot, 'entityGone', (entity) => { if (entity) balls.delete(entity.id); });
    ctx.own(onTick(bot, 'fireballs', () => {
        if (balls.size === 0 || !bot.entity || bot.health <= 0 || !reflexOn(bot, 'self_defense')) return;
        // by id: a provider may hand out another object for the same entity (a stand-in for one just out of view)
        const seen = new Set(knownEntities(bot).map(entity => entity.id));
        const eye = bot.entity.position.offset(0, 1.62, 0);
        const middle = bot.entity.position.offset(0, 0.9, 0);
        let coming = null, coming_distance = REACT;
        for (const [id, ball] of balls) {
            const entity = ball.entity;
            if (entity.isValid === false) { balls.delete(id); continue; }
            ball.speed = Math.min(1.9, (ball.speed + 0.1) * 0.95);
            const pos = entity.position;
            if (pos.x !== ball.seen.x || pos.y !== ball.seen.y || pos.z !== ball.seen.z) {
                // word from the server: where it is, and from the last two places which way it is going
                const step = pos.minus(ball.seen);
                const length = step.norm();
                if (length > 0.3) ball.dir = step.scaled(1 / length);
                const server = pos.distanceTo(eye);
                if (ball.swung && server > ball.server + 0.5) ball.done = true; // it was hit and is on its way back
                ball.server = server;
                ball.seen = pos.clone();
                ball.at = pos.clone();
            } else {
                // until the first word of its direction it is taken to be coming at the bot, as a ghast aims
                let dir = ball.dir;
                if (!dir) {
                    const to = middle.minus(ball.at);
                    const length = to.norm();
                    dir = length > 0.01 ? to.scaled(1 / length) : null;
                }
                if (dir) ball.at = ball.at.plus(dir.scaled(ball.speed));
            }
            if (ball.done) continue;
            // one the bot can't see right now is followed, and answered once it is seen again
            if (!seen.has(id)) continue;
            const to_bot = middle.minus(ball.at);
            if (ball.dir) {
                // not for the bot: it passes more than three blocks off, or it is past and going away
                const along = to_bot.dot(ball.dir);
                const miss = to_bot.minus(ball.dir.scaled(along)).norm();
                if (miss > 3.5 || (along < -1 && !ball.began)) continue;
            }
            const distance = ball.at.distanceTo(eye);
            if (ball.began && Date.now() - ball.began > 2500) { ball.done = true; continue; } // never let one hold the bot for long
            if (distance < coming_distance) { coming = ball; coming_distance = distance; }
        }
        if (!coming) return;
        if (!coming.began) coming.began = Date.now();
        // stand still, and keep whoever is walking the bot from walking it on. Sneak is left as it is: at the end
        // of a bridge it is what holds the bot on
        if (bot.pathfinder) bot.pathfinder.holdUntil = performance.now() + 200;
        for (const key of ['forward', 'back', 'left', 'right', 'sprint', 'jump']) bot.setControlState(key, false);
        if (bot.entity.onGround) { bot.entity.velocity.x = 0; bot.entity.velocity.z = 0; }
        const shooter = coming.shooter;
        const back_to = shooter && shooter.isValid !== false && seen.has(shooter.id) ? shooter.position.offset(0, (shooter.height ?? 4) / 2, 0) : coming.from;
        try { bot.lookAt(back_to, true)?.catch?.(() => {}); } catch (err) { /* gone already */ }
        if (coming.looked >= 1 && coming_distance < SWING) {
            try { bot.attack(coming.entity); coming.swung = true; } catch (err) { /* gone already */ }
        }
        coming.looked++;
    }));
}

// (y1a) A phantom circles high over the bot and swoops at it. It does its harm by touching the bot, and a phantom
// that is hurt on its way in breaks off and goes back up: so whatever the bot is doing and whatever it holds, it
// hits a phantom that comes within reach. With a sword in hand that is also how one is killed without a bow.
// The server does not ask where the bot is looking for a hit, so nothing is turned and nothing is stopped.
function watchSwoopers(ctx, bot) {
    let last_hit = 0;
    let count = 0, about = false;
    ctx.own(onTick(bot, 'phantoms', () => {
        if (!bot.entity || bot.health <= 0 || !reflexOn(bot, 'self_defense')) return;
        // whether there is any phantom about is looked up twice a second, the rest only while there is
        if (count++ % 10 === 0) {
            about = false;
            for (const entity of knownEntities(bot)) if (entity?.name === 'phantom') { about = true; break; }
        }
        if (!about) return;
        const now = Date.now();
        if (now - last_hit < 250) return;
        const eye = bot.entity.position.offset(0, 1.62, 0);
        let nearest = null, nearest_distance = 3.4;
        for (const entity of knownEntities(bot)) {
            if (entity?.name !== 'phantom' || entity.isValid === false) continue;
            const distance = entity.position.offset(0, 0.25, 0).distanceTo(eye);
            if (distance < nearest_distance) { nearest = entity; nearest_distance = distance; }
        }
        // a weapon hits at its full strength only when it has recovered. Nearer than two blocks the hit is made
        // anyway: weak or not, it turns the phantom away
        if (!nearest || (nearest_distance > 2.2 && now - Math.max(last_hit, bot._last_swing ?? 0) < 650)) return;
        try { bot.attack(nearest); last_hit = bot._last_swing = now; } catch (err) { /* gone already */ }
    }));
}

// The hand (src/agent/hand.js). What the server has in use is told to hand.js where the hand is used, and not read
// from bot.usingHeldItem: mineflayer drops that flag at any entity's status packet and when the item in the main
// hand changes, while the server keeps the shield up. A meal or a bow started then is ignored by the server, with
// nothing ever lowering the shield again. So, whoever makes the call (a skill, a reflex, the model's code, the
// auto-eat):
//   - an item put to use is noted, and one used in the main hand while the shield is up lowers the shield first
//   - an item let go of is noted
//   - mineflayer's consume starts the meal itself, not through bot.activateItem: it lowers the shield, and holds
//     the hand to the end of the meal, which is over sooner when the food is let go of
//   - the auto-eat presses the button itself and waits for the server to say the meal is eaten, which can be later
//     than a press is taken to last: the whole meal holds the hand, and when it is over so is the press
// `hand` is the innermost band of each, so what another module refused or stopped never gets here: the hand and the
// shield stay as they were.
// `shield` is what the arrow watch below knows of the shield: whether the watch is raising it right now (`raising`),
// whether it is up because the watch raised it (`mine`), and whether the item in use is the one in the off hand
// (`offHand`).
function keepHand(ctx, bot, shield) {
    // While the shield is up the server ignores another use. So when it may not be let go of, the use is refused:
    // sent all the same, it would be taken for one under way.
    const lowerShield = () => {
        if (!shield.offHand) return;
        try { bot.deactivateItem(); } catch (err) { if (err instanceof Refusal) throw err; }
        if (shield.offHand) throw new Refusal('The shield is up and was not let go of', { code: 'shield_up' });
    };
    ctx.intercept(ACTIVATE_ITEM, 'hand', (next, offHand = false) => {
        if (!offHand) lowerShield();
        shield.offHand = !!offHand;
        if (!offHand) shield.mine = false;
        noteItemUse(bot, offHand);
        const result = next(offHand);
        if (offHand && shield.raising) shield.mine = true;
        return result;
    });
    const meals = []; // what frees the hand of each meal begun through consume, the first begun first
    ctx.intercept(DEACTIVATE_ITEM, 'hand', next => {
        shield.mine = false;
        shield.offHand = false;
        noteItemRelease(bot);
        meals.shift()?.();
        return next();
    });
    ctx.intercept(CONSUME, 'hand', async (next, ...args) => {
        lowerShield();
        const release = holdHand(bot, 'eat');
        meals.push(release);
        try { return await next(...args); } finally {
            release();
            if (meals.includes(release)) meals.splice(meals.indexOf(release), 1);
        }
    });
    ctx.intercept(EAT, 'hand', async (next, ...args) => {
        const release = holdHand(bot, 'eat');
        try { return await next(...args); } finally { release(); noteItemRelease(bot); }
    });
}

// (z1) Not in a fight. A meal takes the sword out of the hand and stands the bot still for 1.6 s, and the auto-eat
// started one at 14 food with a zombie in its face. It waits until nothing hostile is in reach and no fight is on;
// a bot that is starving eats all the same. Entity lookups go through world.js so fair play applies here too.
function waitWithMeals(ctx, bot) {
    const attacking = () => ['action:attack', 'action:attackPlayer'].includes(ctx.agent?.actions?.currentActionLabel);
    ctx.intercept(EAT, 'moment', (next, ...args) => {
        if (bot.food > 6 && bot.entity) {
            if (bot.in_combat || attacking()) return false;
            if (getNearbyEntities(bot, 6).some(entity => entity !== bot.entity && isHostile(entity))) return false;
        }
        return next(...args);
    });
}

// (z1) The shield. Whatever is thrown or shot at the bot (an arrow, a trident, a blaze's fireball, a shulker's
// bullet) is stopped whole by a shield that is up and turned to it, and nothing else the bot can do about a
// projectile comes close. Two things are slow about a shield: it stops nothing for its first five ticks, and it
// only stops what comes from the half-circle in front of the bot. So:
//   - while a mob that shoots is taking aim within range and in sight (the draw shows on it), the shield is up.
//     That costs nothing: the bot goes on with what it was doing. A bot that is standing still also turns to it.
//   - while something is in the air and coming at the bot, the bot is turned to it, whatever it was doing, and
//     whoever was walking it is held for those ticks. Then it is let go.
// The shield has to be in the off hand already: putting it there is not a thing to do on a tick. The hand is only
// taken when nothing else is using an item (a bow being drawn, a meal: hand.js), and anything that wants the main
// hand while this has the shield up gets it: see keepHand. A fight that has raised the shield itself keeps it; this
// only turns the bot for what is in the air.
const THROWN = new Set(['arrow', 'spectral_arrow', 'trident', 'small_fireball', 'shulker_bullet', 'wither_skull', 'llama_spit']);
const AIMERS = new Set(['skeleton', 'stray', 'bogged', 'parched', 'pillager', 'piglin', 'drowned', 'illusioner']);
function watchProjectiles(ctx, bot, shield) {
    const flying = new Map(); // entity id -> entity
    let quiet = 0;          // ticks since there was anything to hold it up for
    let count = 0;
    let aimer = null;       // the mob taking aim at the bot, looked for five times a second
    // The ids of what the bot knows of, looked up with the aimer, and at once when something is thrown: asking
    // for the whole list is a sight test for each entity under fair play, too dear for every tick. By id, since
    // a provider may hand out another object for the same entity
    let seen = new Set();
    let look_now = false;

    // The server sends a projectile's place only now and then (an arrow's once a second, a fireball's twice) and
    // mineflayer does not move it in between, so where it is has to be worked out: from the speed it was thrown
    // with, or for a fireball, which gathers speed, as the fireball reflex does it
    const GATHERS = new Set(['small_fireball', 'wither_skull']);
    ctx.listen(bot, 'entitySpawn', (entity) => {
        if (!entity || !THROWN.has(entity.name)) return;
        flying.set(entity.id, { entity, seen: entity.position.clone(), at: entity.position.clone(), dir: null, speed: 0, age: 0, quiet: 0 });
        look_now = true;
    });
    ctx.listen(bot, 'entityGone', (entity) => { if (entity) flying.delete(entity.id); });

    const inSight = (from, to) => {
        const way = to.minus(from);
        const length = way.norm();
        if (length < 0.5) return true;
        if (!bot.world?.raycast) return true;
        return !bot.world.raycast(from, way.scaled(1 / length), length);
    };
    const findAimer = (known) => {
        const eye = bot.entity.position.offset(0, 1.62, 0);
        let found = null, found_distance = 24;
        for (const entity of known) {
            if (entity === bot.entity || entity.isValid === false) continue;
            let aiming;
            if (entity.name === 'blaze') aiming = !!((metadataField(entity, 'flags') ?? 0) & 1); // alight: about to shoot
            else if (AIMERS.has(entity.name)) aiming = !!((metadataField(entity, 'living_entity_flags') ?? 0) & 1); // its hand is in use
            else continue;
            if (!aiming) continue;
            const distance = entity.position.distanceTo(bot.entity.position);
            if (distance >= found_distance) continue;
            if (!inSight(eye, entity.position.offset(0, (entity.height ?? 1.8) * 0.85, 0))) continue;
            found = entity; found_distance = distance;
        }
        return found;
    };

    // Whether it is down is noted where the let-go goes out (keepHand): one that was refused leaves it up, and mine.
    const lower = () => { if (shield.mine) { try { bot.deactivateItem?.(); } catch (err) { /* refused, or nothing held */ } } };
    // Taken off the agent, it leaves no shield up, and no record of the hand that nobody keeps any more.
    ctx.own(() => { lower(); noteItemRelease(bot); });

    ctx.own(onTick(bot, 'projectiles', () => {
        if (!bot.entity || bot.health <= 0) return;
        if (shield.mine && !bot.usingHeldItem) bot.usingHeldItem = true; // mineflayer's flag fell, the shield did not
        const held = bot.inventory?.slots?.[45];
        if (!reflexOn(bot, 'self_defense') || !held || !held.name.includes('shield')) { lower(); return; }
        // the bow duel has its own shield and its own facing, between all the archers at once: left to it
        if (bot.in_duel) { if (shield.mine) lower(); return; }
        if (count++ % 4 === 0 || look_now) {
            const known = knownEntities(bot);
            seen = new Set(known.map(entity => entity.id));
            aimer = findAimer(known);
            look_now = false;
        } else if (aimer?.isValid === false) aimer = null;

        // what is in the air and will be at the bot within three quarters of a second
        const middle = bot.entity.position.offset(0, 0.9, 0);
        let coming = null, coming_in = 15;
        for (const [id, shot] of flying) {
            const entity = shot.entity;
            if (entity.isValid === false) { flying.delete(id); continue; }
            const gathers = GATHERS.has(entity.name);
            const pos = entity.position;
            shot.age++;
            if (pos.x !== shot.seen.x || pos.y !== shot.seen.y || pos.z !== shot.seen.z) {
                // word from the server: where it is, and from the last two places which way it goes and how fast
                const step = pos.minus(shot.seen);
                const length = step.norm();
                if (length > 0.3) {
                    shot.dir = step.scaled(1 / length);
                    if (!gathers) shot.speed = Math.min(4, length / Math.max(1, shot.quiet));
                }
                shot.seen = pos.clone();
                shot.at = pos.clone();
                shot.quiet = 0;
            } else {
                // an arrow that has had no word for two seconds is lying in the ground
                if (++shot.quiet > 40) { flying.delete(id); continue; }
                if (!shot.dir) {
                    // the speed it was thrown with, or with no word of that, as if it were aimed at the bot
                    const velocity = entity.velocity;
                    const speed = velocity ? Math.sqrt(velocity.x * velocity.x + velocity.y * velocity.y + velocity.z * velocity.z) : 0;
                    if (speed > 0.1) { shot.dir = velocity.scaled(1 / speed); if (!gathers) shot.speed = speed; }
                    else if (shot.age > 2) {
                        const to = middle.minus(shot.at);
                        const length = to.norm();
                        if (length > 0.01) shot.dir = to.scaled(1 / length);
                        if (!gathers && !shot.speed) shot.speed = 1.5;
                    }
                }
                if (shot.dir) shot.at = shot.at.plus(shot.dir.scaled(shot.speed));
            }
            if (gathers) shot.speed = Math.min(1.9, (shot.speed + 0.1) * 0.95);
            // one the bot can't see is followed, and answered once it is seen again
            if (!shot.dir || shot.speed < 0.1 || !seen.has(id)) continue;
            const to_bot = middle.minus(shot.at);
            const distance = to_bot.norm();
            const along = to_bot.dot(shot.dir);
            if (along < -1) continue; // past the bot, or the bot's own
            const miss = Math.sqrt(Math.max(0, distance * distance - along * along));
            if (miss > 2.5 + along * 0.12) continue; // not for the bot (an arrow drops on its way, so not exact)
            const ticks = along / shot.speed;
            if (ticks < coming_in) { coming = shot; coming_in = ticks; }
        }

        // another use of the hand (a bow being drawn, a meal): left alone. A shield already up is turned
        const use = itemInUse(bot);
        const busy_hand = !!use && use !== 'shield';
        if (!coming && !aimer) {
            if (shield.mine && ++quiet > 8) lower();
            return;
        }
        quiet = 0;
        if (busy_hand) return;
        if (!bot.usingHeldItem) {
            // it is up only once the use has gone out: a module may have stopped it (ACTIVATE_ITEM, `protect`)
            shield.raising = true;
            try { bot.activateItem(true); } catch (err) { return; } finally { shield.raising = false; }
            if (!shield.mine) return;
        }
        const still = !bot.pathfinder?.isMoving?.() && !bot.targetDigBlock && !bot.getControlState?.('forward') && !bot.getControlState?.('back');
        const face = coming ? { position: coming.at } : (still ? aimer : null);
        if (!face) return;
        if (coming && bot.pathfinder) bot.pathfinder.holdUntil = performance.now() + 150;
        if (coming && !still) for (const key of ['forward', 'back', 'left', 'right', 'sprint']) bot.setControlState(key, false);
        const dx = face.position.x - bot.entity.position.x, dz = face.position.z - bot.entity.position.z;
        if (dx * dx + dz * dz > 0.04) {
            try { bot.look(Math.atan2(-dx, -dz), shield.mine ? 0 : bot.entity.pitch, true)?.catch?.(() => {}); } catch (err) { /* gone already */ }
        }
    }));
}

function watchHazards(ctx, bot) {
    // The lava guard. Whoever moves the bot (a skill by the controls, a current in shallow water, a mob's
    // blow, a path that drifted), it is not carried into a cell that is lava or has lava under it with
    // nothing solid between. Every tick, when the bot's side is within 0.2 of such a cell beside it, its
    // speed toward that cell is turned into a small speed away — only when pushing away does not send the bot
    // into another hazard block or off a narrow bridge/cliff. Left alone: a bot already in lava (it has to
    // get out, any way); on dry ground while pathfinding, lava pits below (fy-1/fy-2) are trusted to the
    // pathfinder (which may jump or bridge over them), while feet/head-level lava (fy/fy+1) is still guarded.
    const HAZARD_NAMES = new Set(['lava', 'fire', 'soul_fire', 'cactus', 'magma_block', 'campfire', 'soul_campfire', 'sweet_berry_bush', 'wither_rose', 'powder_snow']);
    const lavaGuard = () => {
        const entity = bot.entity;
        if (!entity || entity.isInLava || bot.game?.gameMode === 'creative') return;
        const hasGoal = !!(bot.pathfinder?.goal || bot.pathfinder?.isMoving?.());
        const dryPathing = !entity.isInWater && hasGoal;
        const pos = entity.position;
        const fx = Math.floor(pos.x), fy = Math.floor(pos.y + 0.5), fz = Math.floor(pos.z);
        // Every block read here goes through the fair-play provider, like the other local probes.
        const blockAt = (x, y, z) => localBlock(bot, new Vec3(x, y, z));
        const open = (x, y, z) => { const block = blockAt(x, y, z); return !!block && block.boundingBox !== 'block'; };
        const deadly = (x, z) => {
            if (blockAt(x, fy, z)?.name === 'lava' || blockAt(x, fy + 1, z)?.name === 'lava') return true;
            if (dryPathing) return false;
            if (!open(x, fy, z)) return false; // a wall
            if (blockAt(x, fy - 1, z)?.name === 'lava') return true;
            return open(x, fy - 1, z) && blockAt(x, fy - 2, z)?.name === 'lava';
        };
        const safePushTo = (tx, tz) => {
            for (const dy of [-1, 0, 1]) {
                const b = localBlock(bot, new Vec3(tx, fy + dy, tz));
                if (b && HAZARD_NAMES.has(b.name)) return false;
            }
            if (!entity.isInWater) {
                // never shove a bot off a narrow bridge or cliff
                const floor1 = localBlock(bot, new Vec3(tx, fy - 1, tz));
                const floor2 = localBlock(bot, new Vec3(tx, fy - 2, tz));
                if (floor1?.boundingBox !== 'block' && floor2?.boundingBox !== 'block') return false;
            }
            return true;
        };
        const reach = 0.5; // from the bot's middle: its half width and 0.2
        const off_x = pos.x - fx, off_z = pos.z - fz;
        const push = 0.08;
        let guarded = false;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
            const near_x = dx === 0 || (dx > 0 ? 1 - off_x : off_x) < reach;
            const near_z = dz === 0 || (dz > 0 ? 1 - off_z : off_z) < reach;
            if (!near_x || !near_z) continue;
            if (dx !== 0 && dz !== 0 && !open(fx + dx, fy, fz) && !open(fx, fy, fz + dz)) continue;
            if (!deadly(fx + dx, fz + dz)) continue;
            if (!safePushTo(fx - dx, fz - dz)) {
                // still damp velocity toward the lava without pushing off the opposite edge
                if (dx !== 0 && entity.velocity.x * dx > 0) entity.velocity.x = 0;
                if (dz !== 0 && entity.velocity.z * dz > 0) entity.velocity.z = 0;
                guarded = true;
                continue;
            }
            if (dx !== 0 && entity.velocity.x * dx > -push) entity.velocity.x = -dx * push;
            if (dz !== 0 && entity.velocity.z * dz > -push) entity.velocity.z = -dz * push;
            guarded = true;
        }
        if (guarded) bot.lava_guarded = Date.now();
    };
    // Edge-sneak guard: when bridging, pathfinder sneaks 0.3 blocks past the block edge over empty air.
    // If a path reset, place_error, or partial-search switch clears sneak before a block is placed beneath
    // the bot, gravity immediately drops the bot into the void/lava. Keep sneak held until solid ground is
    // back under the bot's center.
    let wasSneaking = false;
    const edgeSneakGuard = () => {
        const entity = bot.entity;
        if (!entity || bot.game?.gameMode === 'creative') { wasSneaking = false; return; }
        const sneakingNow = bot.getControlState?.('sneak');
        if (wasSneaking && !sneakingNow && entity.onGround && !entity.isInWater && !entity.isInLava && !bot.getControlState?.('jump')) {
            const pos = entity.position;
            const underCenter = localBlock(bot, pos.offset(0, -0.1, 0));
            if (!underCenter || underCenter.boundingBox !== 'block') {
                // Check whether there is a dangerous drop (>=3 blocks) or lava under the bot's center
                const fx = Math.floor(pos.x), fy = Math.floor(pos.y), fz = Math.floor(pos.z);
                let dangerous = true;
                for (let dy = 1; dy <= 3; dy++) {
                    const b = localBlock(bot, new Vec3(fx, fy - dy, fz));
                    if (b?.name === 'lava' || b?.name === 'fire') { dangerous = true; break; }
                    if (b && b.boundingBox === 'block') { dangerous = false; break; }
                }
                if (dangerous) {
                    bot.setControlState('sneak', true);
                    wasSneaking = true;
                    return;
                }
            }
        }
        wasSneaking = bot.getControlState?.('sneak');
    };
    // one handler for the two, so that the second does not run in a tick where the first threw, as it always was
    ctx.own(onTick(bot, 'hazard guards', () => {
        if (!reflexOn(bot, 'self_preservation')) return;
        lavaGuard();
        edgeSneakGuard();
    }, { quiet: true })); // a chunk not loaded: nothing to guard against
}
