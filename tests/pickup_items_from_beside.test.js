// SPDX-License-Identifier: CC0-1.0
// pickupNearbyItems must not dig or place blocks to stand in an item's own cell. A player picks an item up from
// about a block away (the pickup box is the player's own, one block wider on each side and half a block taller
// and deeper), so the bot only needs to get next to it. Digging or placing is a last resort, tried only when
// the caller allows it and walking alone can't get close.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import pf from 'mineflayer-pathfinder';
import { pickupNearbyItems } from '../src/agent/library/skills.js';

const registry = minecraftData('1.21.11');

// Whether a player whose feet are at `feet` picks up an item lying at `item`, as the server decides it: the
// player's box (0.6 wide, 1.8 tall) grown by one block sideways and half a block up and down, touching the
// item's own box (0.25 on a side).
function withinPickup(feet, item) {
    const reach = 0.3 + 1 + 0.125;
    return Math.abs(item.x - feet.x) < reach && Math.abs(item.z - feet.z) < reach &&
        item.y < feet.y + 1.8 + 0.5 && item.y + 0.25 > feet.y - 0.5;
}

/**
 * A pretend bot for the pickup loop, standing at (0, 64, 0) with one item nearby. Each walk the pickup asks
 * for is recorded with the movement settings it used. A walk whose goal is already met changes nothing; any
 * other walk ends in the item's own cell, which may take digging or placing to get into.
 */
function fakeBot({ itemAt, needsDiggingToReach, walkableToItem, botAt = { x: 0.5, y: 64, z: 0.5 }, waterAt = [] }) {
    const item = { id: 7, name: 'item', position: new Vec3(itemAt.x, itemAt.y, itemAt.z) };
    const walks = [];
    const isWater = pos => waterAt.some(([x, y, z]) => x === pos.x && y === pos.y && z === pos.z);
    const bot = Object.assign(new EventEmitter(), {
        username: 'pickup-tester',
        registry,
        version: '1.21.11',
        game: { minY: -64 },
        output: '',
        inventory: { items: () => [], slots: [] },
        entity: { position: new Vec3(botAt.x, botAt.y, botAt.z), effects: {} },
        entities: { [item.id]: item },
        // The cells in `waterAt` hold water; the pickup asks only whether a cell is water.
        blockAt(pos) {
            if (!isWater(pos)) return null;
            return { type: registry.blocksByName.water.id, name: 'water', boundingBox: 'empty', shapes: [], position: pos };
        },
        // The pathfinder reads the block types under water straight from the world, to keep the bot off water
        // lying on lava.
        world: {
            getBlockType: pos => (isWater(pos) ? registry.blocksByName.water.id : registry.blocksByName.air.id),
        },
        controls: [],
        looks: [],
        async lookAt(point) { this.looks.push(point.clone()); },
        // Walking forward moves the bot straight at the item until the item's cell wall stops it, as when the
        // item lies in a notch in a wall. Sneaking is recorded: it is what keeps a real bot from stepping off
        // an edge while it does this.
        setControlState(control, on) {
            this.controls.push([control, on]);
            if (control !== 'forward' || !on) return;
            const wallX = Math.floor(item.position.x) - 0.3;
            const p = this.entity.position;
            this.entity.position = new Vec3(Math.max(p.x, Math.min(item.position.x, wallX)), p.y, item.position.z);
            if (withinPickup(this.entity.position, item.position)) { delete this.entities[item.id]; bot.emit('playerCollect', { username: bot.username }, item); }
        },
        nearestEntity(predicate) {
            return Object.values(this.entities).filter(predicate)
                .sort((a, b) => a.position.distanceTo(this.entity.position) - b.position.distanceTo(this.entity.position))[0] ?? null;
        },
        pathfinder: {
            movements: null,
            bestHarvestTool: () => null,
            setMovements(movements) { this.movements = movements; },
            setGoal() {},
            async goto(goal) {
                const movements = this.movements;
                const placing = movements.scafoldingBlocks.length > 0;
                const here = bot.entity.position.floored();
                const walk = { canDig: movements.canDig, placing, changedWorld: false, liquidCost: movements.liquidCost, goal };
                walks.push(walk);
                if (!goal.isEnd(here)) {
                    // The walk ends in the item's own cell. In an open pit the bot just steps down into it;
                    // otherwise getting in takes digging (deep in a hole) or digging or placing (on a lip).
                    if (!walkableToItem) {
                        const possible = needsDiggingToReach ? movements.canDig : movements.canDig || placing;
                        if (!possible) throw new Error('No path to the goal!');
                        walk.changedWorld = true;
                    }
                    bot.entity.position = item.position.floored().offset(0.5, 0, 0.5);
                }
                // The server hands the item over as soon as the bot is close enough.
                if (withinPickup(bot.entity.position, item.position)) { delete bot.entities[item.id]; bot.emit('playerCollect', { username: bot.username }, item); }
            },
        },
    });
    return { bot, walks, item };
}

test('an item on the lip of a hole, one block up and over, is picked up from where the bot stands', async () => {
    // Seen live: after mining an ore the drop came to rest on the edge of the hole, and the bot placed a block
    // to climb into the item's own cell, though it was already close enough to pick it up.
    const { bot, walks, item } = fakeBot({ itemAt: { x: 1.5, y: 65, z: 0.5 } });
    await pickupNearbyItems(bot, true);
    assert.ok(!bot.entities[item.id], 'the item was picked up');
    assert.ok(walks.length >= 1);
    assert.ok(walks.every(walk => !walk.changedWorld), 'nothing was dug or placed');
    assert.equal(walks[0].canDig, false, 'the first try only walks');
    assert.equal(walks[0].placing, false, 'and places nothing');
    assert.match(bot.output, /Picked up 1 item/);
});

test('an item the bot can only reach by digging is fetched on the second try, when digging is allowed', async () => {
    const { bot, walks, item } = fakeBot({ itemAt: { x: 4.5, y: 62, z: 0.5 }, needsDiggingToReach: true });
    await pickupNearbyItems(bot, true);
    assert.equal(walks.length, 2, `two tries: ${JSON.stringify(walks)}`);
    assert.equal(walks[0].canDig, false, 'walking is tried first');
    assert.equal(walks[1].canDig, true, 'digging only after walking could not get close');
    assert.ok(!bot.entities[item.id], 'the item was picked up');
});

test('without permission to dig, the bot never digs or places for an item', async () => {
    const { bot, walks, item } = fakeBot({ itemAt: { x: 4.5, y: 62, z: 0.5 }, needsDiggingToReach: true });
    await pickupNearbyItems(bot, false);
    assert.ok(walks.length >= 1);
    assert.ok(walks.every(walk => !walk.canDig && !walk.placing), JSON.stringify(walks));
    assert.ok(bot.entities[item.id], 'the item is left where it is');
    assert.match(bot.output, /No items were picked up/);
});

test('an item one block down in a pit beside the bot is fetched, not given up on from above', async () => {
    // From the rim the item is one block over and one down: too low to pick up, since the pickup box reaches
    // only half a block below the feet. "Near enough" must not count that spot.
    const { bot, walks, item } = fakeBot({ itemAt: { x: 1.5, y: 63, z: 0.5 }, walkableToItem: true });
    await pickupNearbyItems(bot, false);
    assert.ok(!bot.entities[item.id], `the item was picked up: ${JSON.stringify(walks)}`);
    assert.ok(walks.every(walk => !walk.changedWorld), 'nothing was dug or placed');
});

test('an item lying on a block lower than a full one is picked up from beside it, not from the cell under it', async () => {
    // Farmland is a sixteenth short of a full block, so a drop lying on it is, in whole cells, one cell under
    // the feet of a bot standing beside it, though it lies at the bot's feet. Seen live: the only place lower
    // was the field's water, and the bot walked into it for a drop it could reach from where it stood.
    const { bot, walks, item } = fakeBot({ itemAt: { x: 1.5, y: 63.9375, z: 0.5 }, walkableToItem: true });
    assert.ok(withinPickup(bot.entity.position, item.position), 'within reach where the bot stands');
    await pickupNearbyItems(bot, false);
    assert.ok(!bot.entities[item.id], 'the item was picked up');
    assert.equal(bot.entity.position.y, 64, `the bot stayed at its own height: ${JSON.stringify(walks)}`);
});

test('an item on top of a wall two blocks high is picked up from the foot of the wall', async () => {
    // The pickup box reaches half a block over the bot's head, and the item lies two blocks over its feet.
    const { bot, walks, item } = fakeBot({ itemAt: { x: 1.5, y: 66, z: 0.5 } });
    assert.ok(withinPickup(bot.entity.position, item.position), 'within reach where the bot stands');
    await pickupNearbyItems(bot, true);
    assert.ok(!bot.entities[item.id], 'the item was picked up');
    assert.ok(walks.every(walk => !walk.changedWorld), `nothing was dug or placed: ${JSON.stringify(walks.map(w => w.changedWorld))}`);
    assert.equal(bot.entity.position.y, 64, 'the bot stayed at the foot');

    // One lying half a block higher still, on a slab up there, is out of reach from the foot.
    const higher = fakeBot({ itemAt: { x: 1.5, y: 66.5, z: 0.5 } });
    assert.ok(!withinPickup(higher.bot.entity.position, higher.item.position));
    await pickupNearbyItems(higher.bot, false);
    assert.ok(higher.bot.entities[higher.item.id], 'left where it is, with no digging or placing allowed');
    assert.ok(higher.walks.every(walk => !walk.goal.isEnd(new Vec3(0, 64, 0))), 'the foot of the wall is no place to pick it up from');
});

test('an item lying beside water is fetched from the bank; one in the water, from the water', async () => {
    // The item lies on farmland at 2, 63, 0, and the cell east of it is water, a block lower than the bank.
    // Both the bank and the water are next to the item and within reach of it.
    const bank = new Vec3(1, 64, 0), water = new Vec3(3, 63, 0);
    const beside = fakeBot({ itemAt: { x: 2.5, y: 63.9375, z: 0.5 }, waterAt: [[3, 63, 0]], botAt: { x: -3.5, y: 64, z: 0.5 }, walkableToItem: true });
    await pickupNearbyItems(beside.bot, false);
    const goal = beside.walks[0].goal;
    assert.equal(goal.isEnd(bank), true, 'the bank ends the walk');
    assert.equal(goal.isEnd(water), false, 'the water does not');

    // The same item afloat in that water: now standing in the water ends the walk too.
    const afloat = fakeBot({ itemAt: { x: 3.5, y: 63.7, z: 0.5 }, waterAt: [[3, 63, 0]], botAt: { x: -3.5, y: 64, z: 0.5 }, walkableToItem: true });
    await pickupNearbyItems(afloat.bot, false);
    assert.equal(afloat.walks[0].goal.isEnd(water), true, 'the water ends the walk for an item in it');
    assert.equal(afloat.walks[0].goal.isEnd(new Vec3(2, 64, 0)), true, 'and so does the bank beside it');
});

test('a pick-up walk counts a step taken in water as dearer than a step on dry ground', async () => {
    // It goes round a pond to an item on the far bank, and still swims to one out in the water: the price is
    // a few steps, not a ban.
    const { bot, walks } = fakeBot({ itemAt: { x: 4.5, y: 62, z: 0.5 }, needsDiggingToReach: true });
    const usual = new pf.Movements(bot).liquidCost;
    await pickupNearbyItems(bot, true);
    assert.equal(walks.length, 2, 'the walking try and the digging one');
    for (const walk of walks) assert.ok(walk.liquidCost > usual && walk.liquidCost < 100, `a few steps (${walk.liquidCost})`);
});

test('an item at the far side of its cell, just out of reach, is fetched with a short sneak forward', async () => {
    // Seen live: a mined diamond slid to the back of its notch in a wall (x 5.875) while the pathfinder stopped
    // the bot at the near edge of the next cell (x 4.32), 1.55 blocks apart, just too far. A player walks the
    // last half step into the wall; the bot does the same, sneaking so it can't walk off an edge.
    const { bot, walks, item } = fakeBot({ itemAt: { x: 1.875, y: 65, z: 0.127 }, botAt: { x: 0.32, y: 64, z: 0.5 } });
    assert.ok(!withinPickup(bot.entity.position, item.position), 'out of reach where the bot stands');
    await pickupNearbyItems(bot, true);
    assert.ok(!bot.entities[item.id], 'the item was picked up');
    assert.ok(walks.every(walk => !walk.changedWorld), `nothing was dug or placed: ${JSON.stringify(walks)}`);
    assert.ok(bot.looks.length >= 1, 'it looked at the item first');
    const sneaking = bot.controls.findIndex(([c, on]) => c === 'sneak' && on);
    const forward = bot.controls.findIndex(([c, on]) => c === 'forward' && on);
    assert.ok(sneaking >= 0 && sneaking < forward, 'it was sneaking before it stepped');
    const last = new Map(bot.controls.map(([c, on]) => [c, on]));
    assert.equal(last.get('forward'), false, 'and let go of forward');
    assert.equal(last.get('sneak'), false, 'and of sneak');
});

test('a blocked approach retries from a different side of the drop', async () => {
    const { bot, item } = fakeBot({ itemAt: { x: 1.95, y: 64, z: 1.5 } });
    const first = bot.entity.position.floored();
    const other = new Vec3(2, 64, 1);
    const attempts = [];
    bot.setControlState = () => {};
    bot.pathfinder.goto = async goal => {
        attempts.push({ acceptsFirst: goal.isEnd(first), acceptsOther: goal.isEnd(other) });
        if (goal.isEnd(first)) return;
        if (goal.isEnd(other)) {
            bot.entity.position = other.offset(0.5, 0, 0.5);
            if (withinPickup(bot.entity.position, item.position)) { delete bot.entities[item.id]; bot.emit('playerCollect', { username: bot.username }, item); }
        }
    };
    await pickupNearbyItems(bot, false);
    assert.deepEqual(attempts, [
        { acceptsFirst: true, acceptsOther: true },
        { acceptsFirst: false, acceptsOther: true },
    ]);
    assert.equal(bot.entities[item.id], undefined);
});
