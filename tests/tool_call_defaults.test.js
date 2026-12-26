// A native tool call that leaves an optional parameter out means the parameter's default, as a typed command that does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ActionManager } from '../src/agent/action_manager.js';
import { executeTool } from '../src/agent/commands/tool_registry.js';

test('"follow me" with no number of seconds is an endless follow, which is taken up again after an interruption', async () => {
    const bot = Object.assign(new EventEmitter(), { output: '', players: {}, entities: {}, entity: { position: { x: 0, y: 0, z: 0 } } });
    const agent = { name: 'Bot', bot, blocked_actions: [], prompter: { profile: {} }, clearBotLogs() {}, requestInterrupt() {} };
    agent.actions = new ActionManager(agent);
    let kept = null;
    const { runAction } = agent.actions;
    // The follow itself is left out: what matters is whether it is still to be resumed once it has begun.
    agent.actions.runAction = function (label, fn, options) {
        return runAction.call(this, label, () => {
            const cancel = this.cancelResume;
            let cancelled = false;
            this.cancelResume = () => { cancelled = true; };
            const following = fn();
            following.catch(() => {});
            this.cancelResume = cancel;
            kept = !cancelled;
            return Promise.resolve();
        }, options);
    };
    await executeTool(agent, 'followPlayer', { player_name: 'Alex' });
    assert.equal(kept, true);
    await executeTool(agent, 'followPlayer', { player_name: 'Alex', seconds: 5 });
    assert.equal(kept, false, 'a timed one is not');
});
