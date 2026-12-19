// Why the bot was disconnected, as the log shows it: the server's own words, whatever form they came in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseKickReason } from '../src/agent/connection_handler.js';

function quietly(t) {
    t.mock.method(console, 'error', () => {});
}

test('structured Minecraft disconnect text is not coerced to [object Object]', t => {
    quietly(t);
    const reason = {type:'compound',value:{text:{type:'string',value:'Custom disconnect message'}}};
    const result = parseKickReason(reason);
    assert.match(result.msg, /Custom disconnect message/);
    assert.doesNotMatch(result.msg, /\[object Object\]/);
});

test('unknown nested disconnect data stays visible and errors keep their message', t => {
    quietly(t);
    const reason = {value:{text:{unexpected:'details'}}};
    assert.match(parseKickReason(reason).msg, /"unexpected":"details"/);
    assert.match(parseKickReason(new Error('Custom failure')).msg, /Custom failure/);
});

test('a kick reason in NBT puts its text and its extra pieces together, in their own case', t => {
    quietly(t);
    const string = value => ({ type: 'string', value });
    const reason = { type: 'compound', value: {
        text: string(''),
        extra: { type: 'list', value: { type: 'compound', value: [
            { text: string('Kicked by an operator: ') },
            { text: string('Go To Bed') },
        ] } },
    } };
    assert.equal(parseKickReason(reason).msg, 'Disconnected: Kicked by an operator: Go To Bed');
});

test('a translated reason shows its key and arguments', t => {
    quietly(t);
    const reason = { translate: 'multiplayer.disconnect.incompatible', with: ['26.3'] };
    assert.equal(parseKickReason(reason).msg, 'Disconnected: multiplayer.disconnect.incompatible 26.3');
});

test('a reason sent as JSON text is read as text', t => {
    quietly(t);
    assert.equal(parseKickReason('{"text":"","extra":[{"text":"Server closed"}]}').type, 'maintenance');
    assert.equal(parseKickReason('{"text":"Bye for now"}').msg, 'Disconnected: Bye for now');
});

test('a refused connection is a network error, not an empty object', t => {
    quietly(t);
    const error = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:25565'), { code: 'ECONNREFUSED' });
    assert.equal(parseKickReason(error).type, 'network_error');
});

test('a throttled login says to wait before reconnecting', t => {
    quietly(t);
    const reason = { type: 'compound', value: { translate: { type: 'string', value: 'Connection throttled! Please wait before reconnecting.' } } };
    const result = parseKickReason(reason);
    assert.equal(result.type, 'throttled');
    assert.match(result.msg, /wait/i);
});

test('a kick for spam is still recognised in a structured reason', t => {
    quietly(t);
    const reason = { type: 'compound', value: { translate: { type: 'string', value: 'disconnect.spam' } } };
    assert.equal(parseKickReason(reason).type, 'behavior');
});
