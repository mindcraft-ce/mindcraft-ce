import test from 'node:test';
import assert from 'node:assert/strict';
import { serverProxy } from '../src/agent/mindserver_proxy.js';

test('open chat only counts other agents that are actually in game', () => {
    const previousAgents = serverProxy.agents;
    const previousSelf = serverProxy.agent;
    try {
        serverProxy.agent = { name: 'andy' };
        serverProxy.agents = [
            { name: 'andy', in_game: true },
            { name: 'jill', in_game: false },
            { name: 'bob', in_game: true },
        ];
        assert.equal(serverProxy.getNumOtherAgents(), 1);
        serverProxy.agents = [{ name: 'andy', in_game: true }, { name: 'jill', in_game: false }];
        assert.equal(serverProxy.getNumOtherAgents(), 0);
    } finally {
        serverProxy.agents = previousAgents;
        serverProxy.agent = previousSelf;
    }
});
