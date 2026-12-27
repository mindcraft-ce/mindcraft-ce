// What a change of an agent's settings asks for: which of the changed ones a running bot takes up at once, and which
// wait for a restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import settings from '../settings.js';
import { APPLIES, appliesWhen, changedSettings, settingsForNow } from '../src/mindcraft/settings_change.js';

const spec = JSON.parse(readFileSync(new URL('../src/mindcraft/public/settings_spec.json', import.meta.url), 'utf8'));
const held = { ...settings, profile: { name: 'andy', model: 'andy/auto' } };
const changed = (after, before = held) => changedSettings(spec, before, after);

test('every setting says when a change of it is taken up', () => {
    const silent = Object.keys(spec).filter(key => key !== 'profile' && !APPLIES.includes(spec[key].applies));
    assert.deepEqual(silent, [], `give each of these "applies" in settings_spec.json, one of ${APPLIES.join(', ')}`);
});

test('only what the bot connects as, who drives it and its own modules\' code need a restart', () => {
    const at = when => Object.keys(spec).filter(key => spec[key].applies === when).sort();
    assert.deepEqual(at('restart'), ['auth', 'extra_modules', 'host', 'minecraft_version', 'port',
        'use_brain_agent', 'use_function_calling', 'world_id']);
    assert.deepEqual(at('start'), ['init_message', 'load_memory', 'pause_before_tools', 'spawn_timeout']);
    assert.deepEqual(at('app'), ['auto_open_ui', 'mindserver_port', 'profiles']);
});

test('a setting nobody has said anything about waits for a restart', () => {
    assert.equal(appliesWhen({ new_one: { type: 'number' } }, 'new_one'), 'restart');
    assert.equal(appliesWhen({}, 'unheard_of'), 'restart');
});

test('the changed settings are sorted by when they are taken up', () => {
    assert.deepEqual(changed({ ...held, max_messages: 30, host: 'elsewhere', init_message: 'Hi', mindserver_port: 1 }),
        { live: ['max_messages'], restart: ['host'], start: ['init_message'], app: ['mindserver_port'] });
});

test('nothing is changed by a form that sends every setting back, each left out one with its default', () => {
    const form = Object.fromEntries(Object.keys(spec).filter(key => key !== 'profile')
        .map(key => [key, spec[key].follows_edition ? held[key] ?? null : structuredClone(held[key] ?? spec[key].default)]));
    assert.deepEqual(changed({ ...form, profile: { ...held.profile } }), { live: [], restart: [], start: [], app: [] });
});

test('objects are compared by what they hold', () => {
    assert.deepEqual(changed({ ...held, fair_play_custom: { ...held.fair_play_custom } }).live, []);
    assert.deepEqual(changed({ ...held, fair_play_custom: { sight: 'all' } }).live, ['fair_play_custom']);
});

test('what a profile holds is taken up at once, but for the settings it overrides that aren\'t, and the skin put on at login', () => {
    assert.deepEqual(changed({ ...held, profile: { ...held.profile, model: 'other', conversing: 'Hi', use_brain_agent: true, skin: { model: 'slim' } } }),
        { live: ['model', 'conversing'], restart: ['use_brain_agent'], start: ['skin'], app: [] });
    assert.deepEqual(changed({ ...held, profile: { name: 'andy' } }).live, ['model'], 'one taken out of the profile is a change too');
});

test('a running bot is given the new settings with what waits for a restart as it has it now', () => {
    const running = { ...held, profile: { ...held.profile } };
    const after = { ...held, max_messages: 30, host: 'elsewhere', profile: { ...held.profile, model: 'other', use_brain_agent: true } };
    const now = settingsForNow(spec, running, after);
    assert.equal(now.max_messages, 30);
    assert.equal(now.host, held.host);
    assert.deepEqual(now.profile, { name: 'andy', model: 'other' });
    assert.equal(after.host, 'elsewhere', 'the settings handed in are left alone');
    assert.equal(after.profile.use_brain_agent, true);
});
