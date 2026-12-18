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
