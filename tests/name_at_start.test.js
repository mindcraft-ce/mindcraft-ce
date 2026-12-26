// Whose name a message of the server starts with.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nameAtStart } from '../src/utils/names.js';

test('a name is matched whole', () => {
    assert.equal(nameAtStart('Andy was slain by Zombie', ['Andy']), 'Andy');
    for (const text of ['Andy2 was slain by Zombie', 'Andy_the_2nd drowned', 'Sam was slain by Andy']) assert.equal(nameAtStart(text, ['Andy']), null, text);
});

test('of several names that fit, the longest is meant', () => {
    assert.equal(nameAtStart('Cool Guy 77 drowned', ['Cool Guy', 'Cool Guy 77', 'Cool']), 'Cool Guy 77');
});
