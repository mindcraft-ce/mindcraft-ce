// While the bot walks, a helper watches for it standing still, and then opens a door, gate or trapdoor
// beside it that may be in its way. A door that is already open is not in the way: the helper leaves it
// open rather than shut it on the bot. Nor is a bot stuck that stands to work a gate, dig or place on its way.
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { startDoorInterval } from '../src/agent/library/skills.js';

// Holds the helper's timer, so a test can step it with a clock of its own.
function fakeClock() {
    const realSetInterval = global.setInterval;
    const realClearInterval = global.clearInterval;
    const realNow = Date.now;
    let now = 1000;
    let callback = null;
    global.setInterval = cb => { callback = cb; return 4242; };
    global.clearInterval = () => {};
    Date.now = () => now;
    return {
        advance: ms => { now += ms; },
        tick: () => callback(),
        restore: () => {
            global.setInterval = realSetInterval;
            global.clearInterval = realClearInterval;
            Date.now = realNow;
        },
    };
}

// A bot standing still in a door's cell, with air all around. `properties` is the door's block state.
function stuckDoorBot(properties) {
    const activated = [];
    const origin = new Vec3(0, 64, 0);
    const bot = {
        output: '', interrupt_code: false,
        entity: { position: origin.clone() },
        blockAt: p => (p.equals(origin)
            ? { name: 'oak_door', position: p.clone(), getProperties: () => properties, _properties: properties }
            : { name: 'air', position: p.clone(), getProperties: () => ({}), _properties: {} }),
        activateBlock: block => { activated.push(block.name); return Promise.resolve(); },
    };
    return { bot, activated };
}

// Starts the helper, lets the bot stand still past the time it waits for, and returns what it clicked.
function standStill(properties, pathfinder) {
    const clock = fakeClock();
    try {
        const { bot, activated } = stuckDoorBot(properties);
        bot.pathfinder = pathfinder;
        startDoorInterval(bot);
        clock.advance(1300);
        clock.tick();
        return activated;
    } finally {
        clock.restore();
    }
}

test('the stuck helper leaves a door that is already open', () => {
    assert.deepEqual(standStill({ open: true, half: 'lower' }), []);
});

test('the stuck helper opens a shut door', () => {
    assert.deepEqual(standStill({ open: false, half: 'lower' }), ['oak_door']);
});

test('the stuck helper leaves a door beside a walk that is digging or placing alone', () => {
    // A block can take longer to dig than the helper waits, and the bot stands still for it.
    for (const busy of ['isBuilding', 'isMining'])
        assert.deepEqual(standStill({ open: false, half: 'lower' }, { isBuilding: () => false, isMining: () => false, [busy]: () => true }), [], busy);
    assert.deepEqual(standStill({ open: false, half: 'lower' }, { isBuilding: () => false, isMining: () => false }), ['oak_door']);
});

test('the stuck helper is not offered to the model as a skill', async () => {
    const { getSkillDocs } = await import('../src/agent/library/index.js');
    assert.equal(getSkillDocs().some(doc => doc.startsWith('skills.startDoorInterval')), false);
});
