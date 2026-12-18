import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { AgentProcess } from '../src/process/agent_process.js';
import * as mindcraft from '../src/mindcraft/mindcraft.js';

function fakeChild() {
    const child = new EventEmitter();
    Object.assign(child, {
        exitCode: null, signalCode: null, signals: [],
        kill(signal) { this.signals.push(signal); return true; },
    });
    return child;
}

test('stopAndWait rejects when the process does not exit in time instead of treating it as gone', async () => {
    const agentProcess = new AgentProcess('never_exits', 0, 'token');
    const child = fakeChild();
    agentProcess.process = child;
    agentProcess.running = true;
    agentProcess.stop_grace_ms = 100;
    await assert.rejects(() => agentProcess.stopAndWait(20), /did not stop within 20 ms/);
    assert.equal(agentProcess.running, true, 'the process is still running after a timeout');
    assert.deepEqual(child.signals, ['SIGINT']);
    await new Promise(resolve => setTimeout(resolve, 130));
    assert.deepEqual(child.signals, ['SIGINT', 'SIGKILL'], 'the grace timer still escalates to SIGKILL');
    // A real exit before the timeout resolves the wait normally.
    const quick = new AgentProcess('exits', 0, 'token');
    const quickChild = fakeChild();
    quick.process = quickChild;
    quick.running = true;
    const waiting = quick.stopAndWait(1000);
    quickChild.exitCode = 0;
    quickChild.emit('exit', 0, null);
    await waiting;
});

test('destroyAgentAndWait keeps the process entry when stopAndWait times out', async () => {
    const name = 'retain_timeout';
    const created = await mindcraft.createAgent({
        profile: { name }, host: '127.0.0.1', port: 1, minecraft_version: 'auto',
    }, { start: false });
    assert.equal(created.success, true, created.error);
    const agentProcess = mindcraft.getAgentProcess(name);
    agentProcess.stopAndWait = async () => { throw new Error('still alive'); };
    await assert.rejects(() => mindcraft.destroyAgentAndWait(name), /still alive/);
    assert.equal(mindcraft.getAgentProcess(name), agentProcess, 'the entry stays until the process really exits');
    mindcraft.destroyAgent(name);
    assert.equal(mindcraft.getAgentProcess(name), undefined);
});
