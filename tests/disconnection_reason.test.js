import test from 'node:test';
import assert from 'node:assert/strict';
import { parseKickReason } from '../src/agent/connection_handler.js';

test('structured Minecraft disconnect text is not coerced to [object Object]', () => {
    const reason = {type:'compound',value:{text:{type:'string',value:'Custom disconnect message'}}};
    const result = parseKickReason(reason);
    assert.match(result.msg, /Custom disconnect message/);
    assert.doesNotMatch(result.msg, /\[object Object\]/);
});

test('unknown nested disconnect data stays visible and errors keep their message', () => {
    const reason = {value:{text:{unexpected:'details'}}};
    assert.match(parseKickReason(reason).msg, /"unexpected":"details"/);
    assert.match(parseKickReason(new Error('Custom failure')).msg, /Custom failure/);
});
