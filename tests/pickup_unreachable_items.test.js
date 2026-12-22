// SPDX-License-Identifier: CC0-1.0
// An item the pickup could not get to is left alone for a while afterwards. A bot told to stay, which picks
// up what drops near it, does not walk at it every second for the whole stay, and the item-collecting mode,
// which asks pickupNearbyItems to fetch what it notices, does not hand it over again either.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import minecraftData from 'minecraft-data';
import { pickupNearbyItems, itemToCollect, stay } from '../src/agent/library/skills.js';

const registry = minecraftData('1.21.11');

// A bot at (0, 64, 0) with an item lying three blocks away. A route to the item is found every time, but no
// walk gets there: it lies in a notch the bot can't get close enough to. Every walk is counted.
function botBesideAStuckItem() {
    const item = { id: 7, name: 'item', position: new Vec3(3.5, 64, 0.5) };
    const bot = {
        registry, version: '1.21.11', game: { minY: -64 }, output: '', interrupt_code: false,
        entity: { position: new Vec3(0.5, 64, 0.5), effects: {} },
        entities: { [item.id]: item },
        inventory: { items: () => [], slots: [], emptySlotCount: () => 36 },
        modes: { exists: () => true, isOn: name => name === 'item_collecting', pause() {} },
        blockAt: () => null,
        world: { getBlockType: () => registry.blocksByName.air.id },
        setControlState() {},
        lookAt: () => Promise.resolve(),
        nearestEntity(predicate) {
            const away = entity => entity.position.distanceTo(this.entity.position);
            return Object.values(this.entities).filter(predicate).sort((a, b) => away(a) - away(b))[0] ?? null;
        },
        walks: 0,
        pathfinder: {
            movements: null,
            setMovements(movements) { this.movements = movements; },
            setGoal() {},
            getPathFromTo: function* () { yield { result: { status: 'success', path: [] } }; },
            goto: () => { bot.walks++; return Promise.reject(new Error('Took too long to reach the goal')); },
        },
    };
    return { bot, item };
}

// The item-collecting rule hands an item over once it has been noticed for a moment: here, with no wait, at the
// second look, or already at the first when a millisecond went by inside it (a busy machine). Once handed over it
// is not handed over again, so the first look's answer counts.
async function noticed(bot, memory) {
    const first = await itemToCollect(bot, memory, 0);
    if (first) return first;
    await new Promise(resolve => setTimeout(resolve, 5));
    return await itemToCollect(bot, memory, 0);
}

test('a stay walks at an item it can\'t get to once, not every second', async () => {
    const { bot, item } = botBesideAStuckItem();
    await stay(bot, 5);
    assert.ok(bot.entities[item.id], 'the item is still there');
    assert.ok(bot.walks >= 1, 'it did try');
    assert.ok(bot.walks <= 2, `the item was tried in one pickup only, not again and again: ${bot.walks} walks`);
});

test('an item the pickup gave up on is not handed over again by the item-collecting rule', async () => {
    const { bot, item } = botBesideAStuckItem();
    await pickupNearbyItems(bot);
    assert.ok(bot.entities[item.id]);
    // The item-collecting mode keeps its own note of the item it last handed over; a fresh one has none.
    assert.equal(await noticed(bot, {}), null);
});

test('the item-collecting rule passes over the item given up on, to the next one', async () => {
    const { bot } = botBesideAStuckItem();
    await pickupNearbyItems(bot);
    const other = { id: 8, name: 'item', position: new Vec3(-4.5, 64, 0.5) };
    bot.entities[other.id] = other;
    assert.equal(await noticed(bot, {}), other);
});

// Only an item that had its tries and is still lying there is given up on. One the pickup ran out of time for,
// after a single try, may be in reach: the next pickup tries it again.
test('an item the pickup ran out of time for after one try is not given up on', async t => {
    const { bot, item } = botBesideAStuckItem();
    const realNow = Date.now;
    let ahead = 0;
    Date.now = () => realNow() + ahead;
    t.after(() => { Date.now = realNow; });
    // the one walk takes the whole of the pickup's time, and doesn't get there
    bot.pathfinder.goto = () => { bot.walks++; ahead += 8000; return Promise.reject(new Error('Took too long to reach the goal')); };
    await pickupNearbyItems(bot);
    assert.equal(bot.walks, 1);
    assert.ok(bot.entities[item.id]);
    assert.equal(await noticed(bot, {}), item);
});
