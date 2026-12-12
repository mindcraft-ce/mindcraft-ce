// The NPC controller works toward its goals one step at a time. A second call while a step is still
// running (two idle events close together) waits for the next turn instead of running alongside it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NPCContoller } from '../src/agent/npc/controller.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function controller() {
    const agent = {
        bot: { time: { timeOfDay: 1000 }, emit() {} },
        isIdle: () => true,
        actions: { resume_func: null, runAction: label => Promise.resolve({ interrupted: false, success: true, label }) },
    };
    const npc = Object.create(NPCContoller.prototype);
    Object.assign(npc, {
        agent, constructions: {}, temp_goals: [], last_goals: {},
        data: { do_routine: false, goals: [], curr_goal: { name: 'any', quantity: 1 }, built: {}, home: null, do_set_goal: false },
        currentBuilding: () => null,
    });
    return npc;
}

test('a step asked for while one is running does not run alongside it', async () => {
    const npc = controller();
    let runs = 0;
    npc.executeGoal = async () => { runs++; await delay(30); };

    await Promise.all([npc.executeNext(), npc.executeNext()]);
    assert.equal(runs, 1);

    await npc.executeNext();
    assert.equal(runs, 2, 'the next step runs once the last one is done');
});

test('a step that throws lets the next one run', async () => {
    const npc = controller();
    let runs = 0;
    npc.executeGoal = () => { runs++; return runs === 1 ? Promise.reject(new Error('build failed')) : Promise.resolve(); };

    await assert.rejects(npc.executeNext(), /build failed/);
    await npc.executeNext();
    assert.equal(runs, 2);
});
