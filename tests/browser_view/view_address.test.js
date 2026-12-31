// The browser view asks nobody who they are, so a bot's process is told the address its MindServer listens on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { pageServer } from '../helpers/page_server.js';
import { AgentProcess } from '../../src/process/agent_process.js';

test('a bot\'s process is given the MindServer\'s address, whichever way that was set', async t => {
    const envOf = () => {
        const started = new AgentProcess('Andy', 1, 'token');
        let env;
        Object.assign(started, { pipeOutput() {}, startWatchdog() {}, spawnProcess: (_node, _args, options) => { env = options.env; return new EventEmitter(); } });
        started.start();
        return env;
    };
    assert.equal(envOf().MINDCRAFT_BIND_HOST, undefined, 'no MindServer');
    await pageServer(t);
    assert.equal(envOf().MINDCRAFT_BIND_HOST, '127.0.0.1');
});
