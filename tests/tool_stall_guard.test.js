import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolStallGuard } from '../src/agent/agents/tool_stall_guard.js';

const call = (name, args = {}) => ({ name, arguments: args });
const ok = text => ({ status: 'ok', text });

test('detects a repeated short sequence of calls even when results change', () => {
    const agent = { bot: { inventory: { items: () => [] } } };
    const guard = new ToolStallGuard(agent, {repeatWarn:100,repeatStop:100,cycleWarn:3,cycleStop:4,stagnantWarn:100,stagnantStop:100});
    const calls = [
        call('blockAt', {x: 1, y: 2, z: 3}),
        call('blockAt', {x: 4, y: 5, z: 6}),
        call('blockAt', {x: 7, y: 8, z: 9}),
    ];
    let warningAt = null, stalledAt = null, step = 0;
    for (let cycle = 0; cycle < 4 && stalledAt === null; cycle++) {
        for (const c of calls) {
            step++;
            const verdict = guard.record(c, ok(`result ${step}`));
            if (verdict.warning && warningAt === null) warningAt = step;
            assert.match(verdict.warning || '', /^$|repeating the same sequence/);
            if (verdict.stalled) { stalledAt = step; assert.equal(verdict.stallKind, 'cycle'); break; }
        }
    }
    assert.equal(warningAt, 9);
    assert.equal(stalledAt, 12);
});

test('warns once then stops a run of calls with no state progress', () => {
    const agent = { bot: { inventory: { items: () => [] }, entity: { position: {x: 0.5, y: 64, z: 0.5} } } };
    const guard = new ToolStallGuard(agent, {repeatWarn:100,repeatStop:100,cycleWarn:100,cycleStop:100,stagnantWarn:3,stagnantStop:5});
    let warningAt = null, stalledAt = null;
    for (let i = 1; i <= 5; i++) {
        const verdict = guard.record(call('blockAt', {x: i, y: 64, z: 0}), ok(`block ${i}`));
        if (verdict.warning && warningAt === null) warningAt = i;
        if (verdict.stalled) { stalledAt = i; assert.equal(verdict.stallKind, 'no_progress'); break; }
    }
    assert.equal(warningAt, 3);
    assert.equal(stalledAt, 5);
});

test('new positions, inventory changes and partial progress reset the guard', () => {
    const position = {x: 0.5, y: 64, z: 0.5};
    let items = [], heldItem = null;
    const agent = { bot: { inventory: { items: () => items }, entity: { position }, get heldItem() { return heldItem; } } };
    const guard = new ToolStallGuard(agent, {repeatWarn:100,repeatStop:100,cycleWarn:100,cycleStop:100,stagnantWarn:2,stagnantStop:4});
    let n = 0;
    const next = (text, result = ok(text)) => guard.record(call('blockAt', {x: ++n, y: 64, z: 0}), result, text);
    assert.equal(next('a').warning, null);
    assert.match(next('b').warning, /without making progress/);

    position.x = 10.5;
    let verdict = next('c');
    assert.equal(verdict.warning, null);
    assert.equal(verdict.stalled, false);
    assert.equal(next('d').warning, null);
    assert.match(next('e').warning, /without making progress/);

    items = [{name: 'raw_iron', count: 1}];
    verdict = next('f');
    assert.equal(verdict.warning, null);
    assert.equal(verdict.stalled, false);

    assert.equal(next('g').warning, null);
    heldItem = {name: 'diamond_pickaxe'};
    assert.match(next('h').warning, /without making progress/);

    verdict = guard.record(call('collectBlocks', {type: 'stone', num: 1}), {status: 'partial', text: 'Broke one block.'}, 'Broke one block.');
    assert.equal(verdict.warning, null);
    assert.equal(verdict.stalled, false);
    assert.equal(next('i').warning, null);
});

test('cancelled calls are ignored and real progress resets the guard', () => {
    const agent = { bot: { inventory: { items: () => [] } } };
    const guard = new ToolStallGuard(agent, {repeatWarn:1,repeatStop:2,cycleWarn:100,cycleStop:100,stagnantWarn:1,stagnantStop:2});
    assert.deepEqual(guard.record(call('stats'), {status: 'cancelled', text: 'stopped'}, 'stopped'), {warning: null, stalled: false, stallKind: null, progressed: false});
    assert.deepEqual(guard.record(call('collectBlocks', {type: 'oak_log', num: 1}), {status: 'ok', text: 'Collected oak log.', broken: 1}, 'Collected oak log.'), {warning: null, stalled: false, stallKind: null, progressed: true});
    assert.equal(guard.stagnant, 0);
});

test('ok results from no-op-capable actions and explicit useOn progress are handled correctly', () => {
    const agent = { bot: { inventory: { items: () => [] } } };
    const guard = new ToolStallGuard(agent, {repeatWarn:2,repeatStop:3,cycleWarn:100,cycleStop:100,stagnantWarn:100,stagnantStop:100});
    const place = call('placeBlockAt', {type: 'stone', x: 1, y: 64, z: 0});
    assert.equal(guard.record(place, {status: 'ok', text: 'Already matches: stone'}).progressed, false);
    assert.equal(guard.record(place, {status: 'ok', text: 'Already matches: stone'}).progressed, false);
    const stopped = guard.record(place, {status: 'ok', text: 'Already matches: stone'});
    assert.equal(stopped.stalled, true);
    assert.equal(stopped.stallKind, 'repeat');

    const useOn = new ToolStallGuard(agent, {repeatWarn:2,repeatStop:3,cycleWarn:100,cycleStop:100,stagnantWarn:100,stagnantStop:100});
    const hoe = call('useOn', {tool_name: 'wooden_hoe', target: 'dirt'});
    assert.equal(useOn.record(hoe, {status: 'ok', text: 'Used wooden_hoe on dirt.', progressed: true}).progressed, true);
    assert.equal(useOn.record(hoe, {status: 'ok', text: 'Used wooden_hoe on dirt.', progressed: true}).progressed, true);
});

test('splitting stacks does not count as inventory progress and progressActions accepts arrays', () => {
    let items = [{name: 'cobblestone', count: 4}];
    const agent = { bot: { inventory: { items: () => items } } };
    const guard = new ToolStallGuard(agent, {repeatWarn:2,repeatStop:3,cycleWarn:100,cycleStop:100,stagnantWarn:100,stagnantStop:100,progressActions: ['breakBlockAt']});
    const query = call('blockAt', {x: 1, y: 2, z: 3});
    assert.equal(guard.record(query, ok('stone')).progressed, false);
    items = [{name: 'cobblestone', count: 2}, {name: 'cobblestone', count: 2}];
    assert.equal(guard.record(query, ok('stone')).progressed, false);
    assert.equal(guard.record(call('breakBlockAt', {x: 1, y: 2, z: 3}), ok('Broke stone.')).progressed, true);
});

const failure = text => ({ status: 'failed', text });
/** A guard on a bot that stands at `position`, which a test moves, with `items` in its bag. */
function placedGuard(options = {}) {
    const position = { x: 0.5, y: 64, z: 0.5 }, items = [];
    const questions = new Set(['stats', 'inventory', 'nearbyBlocks']);
    const guard = new ToolStallGuard({ bot: { inventory: { items: () => items }, entity: { position } } }, { isAction: name => !questions.has(name), ...options });
    return { guard, position, items };
}

test('a call that fails three times in the same words ends the job, wherever the bot steps meanwhile', () => {
    const { guard, position } = placedGuard();
    const craft = call('craftRecipe', { recipe_name: 'iron_pickaxe', num: 1 });
    const words = 'You do not have the resources to craft a iron_pickaxe.';
    assert.equal(guard.record(craft, failure(words)).stalled, false);
    position.x += 1;
    const second = guard.record(craft, failure(words));
    assert.equal(second.stalled, false);
    assert.match(second.warning, /failed twice/, 'the model is told before it is ended');
    position.x += 9; // chased off by a mob, say: a craft is no better there
    const third = guard.record(craft, failure(words));
    assert.equal(third.stalled, true);
    assert.equal(third.stallKind, 'repeat');
});

test('questions and a step aside between do not start the count again', () => {
    const { guard, position } = placedGuard();
    const craft = call('craftRecipe', { recipe_name: 'stick', num: 1 });
    guard.record(craft, failure('No.'));
    guard.record(call('inventory'), ok('You have nothing.'));
    guard.record(craft, failure('No.'));
    position.z += 2;
    guard.record(call('goToCoordinates', { x: 0, y: 64, z: 2 }), ok('You have reached 0, 64, 2.'));
    assert.equal(guard.record(craft, failure('No.')).stalled, true);
});

test('other words, other arguments, new things in the bag or another action done start it again', () => {
    const craft = call('craftRecipe', { recipe_name: 'stick', num: 1 });
    const between = [
        ({ items }) => items.push({ name: 'oak_planks', count: 1 + items.length }),
        ({ guard }) => guard.record(call('equip', { item_name: 'stone_axe' }), ok('Equipped.')),
        ({ guard, position }) => { position.x += 20; guard.record(call('goToPlayer', { player_name: 'Sam' }), ok('You have reached Sam.')); },
    ];
    for (const change of between) {
        const placed = placedGuard();
        for (let i = 0; i < 4; i++) { assert.equal(placed.guard.record(craft, failure('No.')).stalled, false); change(placed); }
    }
    const { guard } = placedGuard();
    for (let i = 0; i < 6; i++) assert.equal(guard.record(call('craftRecipe', { recipe_name: 'stick', num: 1 }), failure(`No ${i}.`)).stalled, false);
    const other = placedGuard().guard;
    for (let i = 0; i < 6; i++) assert.equal(other.record(call('craftRecipe', { recipe_name: 'stick', num: i }), failure('No.')).stalled, false);
});

test('a walk or a dig that gets on, failing in the same words each time, is not cut short', () => {
    for (const [name, step] of [['goToCoordinates', { x: 6 }], ['collectBlocks', { z: 5 }], ['digDown', { y: -4 }], ['goToCoordinates', { x: 2 }]]) {
        const { guard, position } = placedGuard();
        for (let i = 0; i < 12; i++) {
            for (const [axis, by] of Object.entries(step)) position[axis] += by;
            const verdict = guard.record(call(name, { x: 500, y: 64, z: 0 }), failure('Took too long to get there.'));
            assert.equal(verdict.stalled, false, `${name}, ${JSON.stringify(step)}, try ${i + 1}`);
        }
    }
    const { guard } = placedGuard();
    for (let i = 0; i < 8; i++) assert.equal(guard.record(call('collectBlocks', { type: 'stone', num: 9 }), { status: 'partial', text: 'Broke one.' }).stalled, false);
});

test('a walk that goes back and forth over the same ground, failing alike, is ended', () => {
    const { guard, position } = placedGuard();
    let tries = 0;
    for (; tries < 10; tries++) {
        position.x = tries % 2 ? 0.5 : 12.5;
        if (guard.record(call('goToCoordinates', { x: 500, y: 64, z: 0 }), failure('No path.')).stalled) break;
    }
    assert.ok(tries <= 3, `ended at try ${tries + 1}`);
});
