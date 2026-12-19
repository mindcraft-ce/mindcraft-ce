// The settings forms read each field by its type in settings_spec.json. Text in an object or array field that
// isn't JSON of that type is refused with a reason, never sent as a string, and a cleared number, object or
// array field means the setting's default.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageText, pageFunctions } from './helpers/page_script.js';

const html = pageText('index.html');
const spec = JSON.parse(readFileSync(new URL('../src/mindcraft/public/settings_spec.json', import.meta.url), 'utf8'));

// the form as buildForm makes it, every field holding its default, with `edits` typed over them
function formWith(edits) {
    const inputs = {};
    for (const [key, cfg] of Object.entries(spec)) {
        if (key === 'profile') continue;
        const value = edits[key] ?? cfg.default;
        inputs['agent-' + key] = cfg.type === 'boolean' ? { checked: value === true }
            : { value: Object.hasOwn(edits, key) ? edits[key] : typeof value === 'object' ? JSON.stringify(value) : String(value ?? '') };
    }
    const scope = { settingsSpec: spec, byId: (id) => inputs[id] ?? null };
    return pageFunctions(html, ['readForm'], scope).readForm;
}

const byType = (type) => Object.keys(spec).filter(key => key !== 'profile' && spec[key].type === type);

test('every object and array field refuses text that isn\'t JSON of its type, and says which', () => {
    const fields = [...byType('object'), ...byType('array')];
    assert.ok(fields.includes('blocked_actions') && fields.includes('decisions'));
    for (const key of fields) {
        const wrong = spec[key].type === 'array' ? '{"a": 1}' : '["a"]';
        for (const text of ['{not json', wrong, 'null', '5']) {
            const problems = [];
            const values = formWith({ [key]: text })('agent-', problems);
            assert.equal(Object.hasOwn(values, key), false, `${key} sent ${JSON.stringify(text)}`);
            assert.equal(problems.length, 1, `${key} ${text}`);
            assert.match(problems[0], new RegExp(spec[key].label ?? key));
        }
    }
});

test('valid JSON of the field\'s type is sent as that value', () => {
    const problems = [];
    const values = formWith({ blocked_actions: '["!attack"]', usage_budget: '{"usd_per_session": 2}' })('agent-', problems);
    assert.deepEqual(problems, []);
    assert.deepEqual(values.blocked_actions, ['!attack']);
    assert.deepEqual(values.usage_budget, { usd_per_session: 2 });
});

test('a cleared number, object or array field is the setting\'s default', () => {
    const cleared = {};
    for (const key of [...byType('number'), ...byType('object'), ...byType('array')]) cleared[key] = '';
    const problems = [];
    const values = formWith(cleared)('agent-', problems);
    assert.deepEqual(problems, []);
    for (const key of Object.keys(cleared)) assert.deepEqual(values[key], spec[key].default, key);
    assert.equal(values.max_messages, spec.max_messages.default);
    assert.notEqual(values.max_messages, 0);
});

test('typed numbers are numbers, and text fields keep what was typed', () => {
    const values = formWith({ max_messages: '30', port: '-1', brain_model: '' })('agent-');
    assert.equal(values.max_messages, 30);
    assert.equal(values.port, -1);
    assert.equal(values.brain_model, '');
});

test('Apply sends nothing while a field can\'t be read, and says which', () => {
    const inputs = { 'agent-decisions': { value: '{"enabled": tru' }, 'agent-max_messages': { value: '20' } };
    const classes = new Set();
    const status = { textContent: '', dataset: {}, classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) } };
    const sent = [];
    const scope = {
        settingsSpec: { decisions: spec.decisions, max_messages: spec.max_messages, load_memory: spec.load_memory },
        byId: (id) => id === 'settingsStatus' ? status : inputs[id] ?? null,
        socket: { emit: (...args) => sent.push(args) },
        settingsAgent: 'andy', originalSettings: { profile: { name: 'andy' } },
        readProfileForm: () => ({ name: 'andy' }),
        settingsDialog: { close() {} }, onSettingsInput() {},
    };
    const { applySettings } = pageFunctions(html, ['readForm', 'applySettings'], scope);
    applySettings(true);
    assert.equal(sent.length, 0);
    assert.match(status.textContent, new RegExp(spec.decisions.label ?? 'decisions'));
    assert.equal(classes.has('error'), true);
});
