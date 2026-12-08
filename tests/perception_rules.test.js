// SPDX-License-Identifier: CC0-1.0
// The rules of sight: the strict values, the changes they take, and the ones they refuse.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SIGHT_RULES, sightRules, sightRuleFault } from '../src/agent/perception/rules.js';

test('with nothing changed, the rules are the strict ones: a survival player\'s own eyes and ears', () => {
    const rules = sightRules();
    assert.deepEqual(rules, SIGHT_RULES);
    assert.equal(rules.sight, 'rays');
    assert.equal(rules.players_through_walls, 'nametag');
    assert.equal(rules.fov_degrees, 70);
    assert.ok(Object.isFrozen(rules));
});

test('a rule can be changed by name, and the rest stay strict', () => {
    const rules = sightRules({ fov_degrees: 360, sight: 'all', sight_distance: 48 });
    assert.equal(rules.fov_degrees, 360);
    assert.equal(rules.sight, 'all');
    assert.equal(rules.sight_distance, 48);
    assert.equal(rules.hearing_radius, SIGHT_RULES.hearing_radius);
    assert.equal(SIGHT_RULES.fov_degrees, 70, 'the strict rules themselves are untouched');
});

test('a rule that does not exist, or a value it cannot take, is refused when the rules are made', () => {
    assert.throws(() => sightRules({ x_ray: true }), /Unknown rule of sight: x_ray/);
    assert.throws(() => sightRules({ sight: 'psychic' }), /The rule of sight sight must be one of rays, open_face, all/);
    assert.throws(() => sightRules({ fov_degrees: 200 }), /fov_degrees must be the game's field of view/);
    assert.throws(() => sightRules({ hearing_radius: -1 }), /hearing_radius must be a number of blocks, 0 or more/);
    assert.throws(() => sightRules({ entity_distance: Infinity }), /entity_distance must be/);
    assert.throws(() => sightRules({ sight_distance: 0 }), /sight_distance must be "server" or a positive number/);
});

test('each rule says what is wrong with a value, or nothing when the value is one it takes', () => {
    assert.equal(sightRuleFault('fov_degrees', 30), null);
    assert.equal(sightRuleFault('fov_degrees', 110), null);
    assert.equal(sightRuleFault('fov_degrees', 360), null, 'all around');
    assert.match(sightRuleFault('fov_degrees', 29), /^must be /);
    assert.equal(sightRuleFault('sight_distance', 'server'), null);
    assert.equal(sightRuleFault('players_through_walls', false), null);
    assert.match(sightRuleFault('players_through_walls', 'sometimes'), /^must be one of/);
    assert.equal(sightRuleFault('hearing_radius', 0), null);
});
