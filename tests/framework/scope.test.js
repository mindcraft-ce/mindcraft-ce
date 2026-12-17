// Scopes: what is attached for a stretch of an agent's life is undone when the stretch ends.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createScope } from '../../src/agent/framework/scope.js';

test('ending a scope undoes what it owns, newest first, and only once', () => {
    const undone = [];
    const scope = createScope();
    scope.own(() => undone.push('first'));
    scope.own({ dispose: () => undone.push('dispose') });
    scope.own({ stop: () => undone.push('stop') });
    scope.own({ close: () => undone.push('close') });
    scope.end();
    scope.end();
    assert.deepEqual(undone, ['close', 'stop', 'dispose', 'first']);
    assert.equal(scope.ended, true);
});

test('own hands back what it was given, and refuses what it could never undo', () => {
    const scope = createScope();
    const timer = { stop() {} };
    assert.equal(scope.own(timer), timer);
    assert.throws(() => scope.own({}), /dispose, stop or close/);
    assert.throws(() => scope.own(null), /dispose, stop or close/);
});

test('one disposable that throws is reported and the rest are still undone', () => {
    const undone = [];
    const errors = [];
    const scope = createScope({ onError: error => errors.push(error.message) });
    scope.own(() => undone.push('a'));
    scope.own(() => { throw new Error('stuck'); });
    scope.own(() => undone.push('c'));
    scope.end();
    assert.deepEqual(undone, ['c', 'a']);
    assert.deepEqual(errors, ['stuck']);
});

test('what is owned after the end is undone at once', () => {
    const undone = [];
    const scope = createScope();
    scope.end();
    scope.own(() => undone.push('late'));
    assert.deepEqual(undone, ['late']);
});

test('a child ends with its parent, in its place among what the parent owns', () => {
    const undone = [];
    const parent = createScope();
    parent.own(() => undone.push('before'));
    const child = parent.child();
    child.own(() => undone.push('child'));
    parent.own(() => undone.push('after'));
    parent.end();
    assert.deepEqual(undone, ['after', 'child', 'before']);
    assert.equal(child.ended, true);
});

test('a child that ended by itself is not ended again, nor kept, by its parent', () => {
    let ends = 0;
    const parent = createScope();
    for (let round = 0; round < 3; round++) {
        const child = parent.child();
        child.own(() => ends++);
        child.end();
    }
    assert.equal(ends, 3);
    parent.end();
    assert.equal(ends, 3);
});
