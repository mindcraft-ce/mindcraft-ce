// The planned route as the MindServer page is told of it (src/agent/page/route.js): what is left of the walk, in as few
// points as draw it, and only while there is one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { answerPage, pageStateOf } from '../../src/agent/page/points.js';
import { corners, showPlannedRoute } from '../../src/agent/page/route.js';
import { attach } from '../helpers/attach.js';

const step = (x, y, z, more = {}) => ({ x: x + 0.5, y, z: z + 0.5, toBreak: [], toPlace: [], ...more });

function walker(goal = null) {
    const bot = Object.assign(new EventEmitter(), { pathfinder: { goal } });
    const agent = { name: 'Andy', bot };
    attach(agent, showPlannedRoute);
    return { bot, agent, route: () => pageStateOf(agent).planned_route };
}

test('a straight stretch is its two ends, and a turn or a change of slope is a point', () => {
    assert.deepEqual(corners([]), []);
    assert.deepEqual(corners([[0, 64, 0]]), [[0, 64, 0]]);
    assert.deepEqual(corners([[0, 64, 0], [1, 64, 0], [2, 64, 0], [3, 64, 1], [4, 64, 2], [5, 65, 3]]),
        [[0, 64, 0], [2, 64, 0], [4, 64, 2], [5, 65, 3]]);
    assert.deepEqual(corners([[0, 64, 0], [2, 64, 0], [3, 64, 0]]), [[0, 64, 0], [3, 64, 0]], 'a jump goes the same way as a step');
});

test('the page is told the steps left, with what is dug and placed on them and where the walk ends', () => {
    const { bot, route } = walker({ x: 3, y: 64, z: 1 });
    assert.equal(route(), null, 'nothing before a walk');
    const path = [step(1, 64, 0), step(2, 64, 0, { toBreak: [{}, {}] }), step(3, 64, 1, { toPlace: [{}] })];
    bot.emit('path_update', { status: 'success', path });
    assert.deepEqual(route(), { status: 'success', points: [[1, 64, 0], [2, 64, 0], [3, 64, 1]], steps: 3, digs: 2, places: 1, goal: { x: 3, y: 64, z: 1 } });
    path.shift(); // as the pathfinder does with each step it has passed
    assert.deepEqual(route().points, [[2, 64, 0], [3, 64, 1]]);
    assert.equal(route().steps, 2);
});

test('a new plan takes the place of the one before, and the end of a walk leaves none', () => {
    const { bot, route } = walker();
    const plan = x => bot.emit('path_update', { status: 'partial', path: [step(x, 64, 0)] });
    for (const event of ['path_reset', 'path_stop', 'goal_reached']) {
        plan(1);
        plan(2);
        assert.deepEqual(route().points, [[2, 64, 0]]);
        bot.emit(event);
        assert.equal(route(), null, event);
    }
    plan(1);
    bot.emit('path_update', { status: 'noPath', path: [] });
    assert.equal(route(), null);
});

test('a goal with no place of its own is left out, and one with no height has none', () => {
    const goalOf = goal => { const { bot, route } = walker(goal); bot.emit('path_update', { status: 'success', path: [step(1, 64, 0)] }); return route().goal; };
    assert.equal(goalOf(null), null);
    assert.equal(goalOf({ goals: [] }), null);
    assert.deepEqual(goalOf({ x: 10, z: -4 }), { x: 10, y: null, z: -4 });
});

test('a very long route is cut, and its count is still of all of it', () => {
    const { bot, route } = walker();
    bot.emit('path_update', { status: 'success', path: Array.from({ length: 3000 }, (_, i) => step(i, 64, i % 2)) });
    assert.equal(route().points.length, 500);
    assert.equal(route().steps, 3000);
});

test('it can be asked for as well', async () => {
    const { bot, agent } = walker();
    assert.deepEqual(await answerPage(agent, 'planned_route'), { result: null });
    bot.emit('path_update', { status: 'success', path: [step(1, 64, 0)] });
    assert.equal((await answerPage(agent, 'planned_route')).result.steps, 1);
});
