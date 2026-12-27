// The settings forms in sections (src/mindcraft/public/settings_sections.js): every setting in one of them, what is
// said of a setting that does nothing, and the search.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunctions, pageText } from '../helpers/page_script.js';
import { visionSettings } from '../../src/agent/vision/vision_settings.js';

const spec = JSON.parse(readFileSync(new URL('../../src/mindcraft/public/settings_spec.json', import.meta.url), 'utf8'));
const defaults = () => structuredClone(Object.fromEntries(Object.entries(spec).map(([key, cfg]) => [key, cfg.default])));

// The script is only declarations until the page starts it, so all of it can be made here, with stand-ins for the page's own.
const NAMES = ['SETTING_SECTIONS', 'SETTING_NEEDS', 'PROFILE_DECIDES', 'sectionInUse', 'settingChanged', 'settingIdle', 'settingFound', 'onSectionField', 'drawSections', 'SECTION_FORMS'];
function sections(page = {}) {
    const scope = { settingsSpec: spec, byId: () => null, readForm: () => ({}), originalSettings: null, createProfile: {}, ...page };
    pageFunctions(pageText('index.html'), ['settingValue'], scope);
    const made = new Function(...Object.keys(scope), `${pageText('settings_sections.js')}\nreturn { ${NAMES.join(', ')} };`)(...Object.values(scope));
    return { ...made, section: id => made.SETTING_SECTIONS.find(section => section.id === id) };
}

// the settings buildForm makes a field for under Advanced
const [, main] = pageText('index.html').match(/const CREATE_MAIN = new Set\(\[(.*?)\]\)/);
const fielded = Object.keys(spec).filter(key => key !== 'profile' && spec[key].applies !== 'app' && !main.includes(`'${key}'`));

test('every setting under Advanced is in one section, and in one alone', () => {
    const listed = sections().SETTING_SECTIONS.flatMap(({ parent, keys }) => parent ? [parent, ...keys] : keys);
    assert.deepEqual(fielded.filter(key => !listed.includes(key)), [], 'put these in a section of settings_sections.js');
    assert.deepEqual(listed.filter(key => !fielded.includes(key)), [], 'these have no field');
    assert.deepEqual(listed.filter((key, i) => listed.indexOf(key) !== i), [], 'these are in two');
});

test('what a setting needs is a setting, with a value it can have', () => {
    const { SETTING_NEEDS, SETTING_SECTIONS, PROFILE_DECIDES } = sections();
    const needs = [...Object.values(SETTING_NEEDS).flat(), ...SETTING_SECTIONS.filter(({ parent }) => parent).map(({ parent, value }) => ({ key: parent, is: value }))];
    for (const { key, is, not, met, why } of needs) {
        if (met) { assert.ok(spec[key] && why, key); continue; }
        const value = is ?? not;
        assert.ok(spec[key]?.options ? spec[key].options.includes(value) : spec[key]?.type === 'boolean' && value === true, key);
    }
    for (const key of [...Object.keys(SETTING_NEEDS), ...PROFILE_DECIDES]) assert.ok(spec[key], key);
});

test('a bot as it ships has nothing to say of itself but what waits for the Brain or a map', () => {
    const { SETTING_SECTIONS, settingIdle, settingChanged } = sections();
    const values = defaults();
    for (const section of SETTING_SECTIONS) for (const key of section.keys) {
        assert.equal(settingChanged(values, key), false, key);
        if (section.id !== 'brain' && section.id !== 'map') assert.equal(settingIdle(values, {}, key, section), '', key);
    }
});

test('a setting that does nothing says what it needs, while it is on', () => {
    const { settingIdle, section } = sections();
    const idle = (key, given, profile = {}, id = null) => settingIdle({ ...defaults(), ...given }, profile, key, id && section(id));
    assert.equal(idle('code_timeout_mins', { code_timeout_mins: 5 }), 'Does nothing while allow_insecure_coding is off');
    assert.equal(idle('code_timeout_mins', {}), '');
    assert.equal(idle('fair_play_custom', { fair_play_custom: { ores_through_walls: true } }), 'Does nothing unless fair_play is custom');
    assert.equal(idle('fair_play_custom', { fair_play: 'custom', fair_play_custom: { ores_through_walls: true } }), '');
    assert.equal(idle('native_vision', { native_vision: true, allow_vision: true, fair_play: 'strict' }), 'Does nothing while fair_play is strict');
    assert.equal(idle('vision_image_width', { vision_image_width: 400 }), 'Does nothing while native_vision is off');
    assert.equal(idle('vision_image_width', { vision_image_width: 400, native_vision: true }), '');
    for (const key of ['topography_far_line', 'topography_max_chars', 'topography_render_chunks', 'topography_perception_materials', 'topography_perception_timeout_ms']) {
        const map = { cartography_enabled: true, [key]: spec[key].type === 'boolean' ? true : 7 };
        assert.equal(idle(key, { ...map, topography_perception: false }, {}, 'map'), 'Does nothing while topography_perception is off', key);
        assert.equal(idle(key, map, {}, 'map'), '', key);
        assert.equal(idle(key, { ...map, topography_perception: false }, { topography_perception: true }, 'map'), '', key);
    }
    assert.match(idle('use_brain_agent', { use_brain_agent: true, use_function_calling: false }), /can't start/);
});

test('the model\'s own camera is there under custom fair play only when that lets the bot see all, as the bot has it', () => {
    const { settingIdle } = sections();
    const camera = { native_vision: true, allow_vision: true };
    const cases = [[{ fair_play: 'off' }], [{ fair_play: 'strict' }], [{ fair_play: 'custom' }], [{ fair_play: 'custom', fair_play_custom: { sight: 'all' } }],
        [{ fair_play: 'custom', fair_play_custom: { sight: 'rays' } }], [{ fair_play: 'strict', fair_play_custom: { sight: 'all' } }],
        [{ fair_play: 'custom' }, { fair_play_custom: { sight: 'all' } }], [{ fair_play: 'custom', fair_play_custom: { sight: 'all' } }, { fair_play_custom: {} }],
        [{ fair_play: 'off', fair_play_custom: { ores_through_walls: true } }]];
    for (const [given, profile = {}] of cases) {
        const values = { ...defaults(), ...camera, ...given };
        assert.equal(settingIdle(values, profile, 'native_vision') === '', visionSettings(profile, values).nativeVision, JSON.stringify([given, profile]));
    }
});

test('what a profile says of narration counts for the settings of it', () => {
    const { settingIdle } = sections();
    const values = { ...defaults(), tool_narration: 'none', tool_narration_every: 9 };
    assert.equal(settingIdle(values, {}, 'tool_narration_every'), 'Does nothing unless tool_narration is periodic');
    assert.equal(settingIdle(values, { tool_narration: 'periodic' }, 'tool_narration_every'), '');
});

test('where the profile decides, its value is the one that counts', () => {
    const { sectionInUse, settingIdle, section } = sections();
    const values = defaults();
    assert.equal(sectionInUse(section('brain'), values, {}), false);
    assert.equal(sectionInUse(section('brain'), values, { use_brain_agent: true }), true);
    assert.equal(settingIdle(values, { use_brain_agent: true }, 'use_rp_agent', section('brain')), '');
    assert.match(settingIdle({ ...values, use_function_calling: false }, { use_brain_agent: true }, 'use_brain_agent'), /can't start/, 'also where it is the profile that turns it on');
    // writing code goes by the setting alone, whatever a profile says
    assert.match(settingIdle({ ...values, code_timeout_mins: 5 }, { allow_insecure_coding: true }, 'code_timeout_mins'), /while allow_insecure_coding is off/);
});

test('changed is what is not at its default, in whatever order it was written', () => {
    const { settingChanged } = sections();
    const { usd_per_day, ...rest } = spec.usage_budget.default;
    assert.equal(settingChanged({ usage_budget: { ...rest, usd_per_day } }, 'usage_budget'), false);
    assert.equal(settingChanged({ usage_budget: { ...rest, usd_per_day: 2 } }, 'usage_budget'), true);
    assert.equal(settingChanged({ blocked_actions: ['!attack'] }, 'blocked_actions'), true);
    assert.equal(settingChanged({}, 'decisions'), true, 'a text that can\'t be read has no value');
});

test('the search finds a setting by any words of its name or what it is, however they are written', () => {
    const { settingFound } = sections();
    const text = ['max_context_images', spec.max_context_images.description];
    for (const typed of ['max_context', 'Max Context', 'images', 'images max', 'context images']) assert.ok(settingFound(typed, ...text), typed);
    assert.ok(!settingFound('images creeper', ...text));
});

/** A form with these settings drawn in it, whose rows say whether they are shown. */
function drawnForm(id, given, profile = {}) {
    const values = { ...defaults(), ...given };
    const node = (key = '') => { const inside = {}; return { hidden: false, textContent: key, title: '', classList: { toggle() {} }, append() {}, setAttribute() {},
        querySelector: what => inside[what] ??= node(key) }; };
    const made = sections({ byId: () => null, readForm: () => ({ ...values }), document: { createElement: () => node() }, originalSettings: { profile } });
    const section = made.section(id), el = node();
    const rows = section.keys.map(key => ({ key, row: node(key) }));
    const shown = () => rows.filter(({ row }) => !row.hidden).map(({ key }) => key);
    const page = Object.assign(made.SECTION_FORMS['agent-'], { search: { value: '' }, only: { checked: false }, drawn: [{ section, el, rows }] });
    made.drawSections('agent-');
    return { shown, el, warning: () => el.querySelector('.section-note.warn').textContent, set(key, value) { values[key] = value; made.onSectionField('agent-', { id: `agent-${key}` }); },
        only(on) { page.only.checked = on; made.onSectionField('agent-', page.only); }, search(text) { page.search.value = text; made.onSectionField('agent-', page.search); } };
}

test('a field stays in view while it is changed, until something else is looked for', () => {
    const page = drawnForm('models', { max_messages: 30 });
    page.only(true);
    assert.deepEqual(page.shown(), ['max_messages']);
    page.set('max_messages', spec.max_messages.default); // emptied, on the way to another number
    assert.deepEqual(page.shown(), ['max_messages']);
    assert.equal(page.el.hidden, false);
    page.set('max_messages', 40);
    page.set('max_messages', spec.max_messages.default);
    page.search('m');
    assert.deepEqual(page.shown(), []);
    page.search('');
    page.only(false);
    page.only(true);
    assert.equal(page.el.hidden, true);
});

test('a section whose head holds the setting stays too', () => {
    const page = drawnForm('brain', { use_brain_agent: true });
    page.only(true);
    assert.equal(page.el.hidden, false);
    page.set('use_brain_agent', false);
    assert.equal(page.el.hidden, false);
    page.only(true);
    assert.equal(page.el.hidden, true);
});

test('a section says when the profile sets what is in its head to something else', () => {
    const warning = (cartography_enabled, own) => drawnForm('map', { cartography_enabled }, { cartography_enabled: own }).warning();
    assert.equal(warning(true, false), 'Its profile sets cartography_enabled to false, which counts over this');
    for (const own of [true, null, undefined]) assert.equal(warning(true, own), '', String(own));
    assert.match(drawnForm('brain', { use_function_calling: false }, { use_brain_agent: true }).warning(), /can't start.*Its profile sets use_brain_agent to true/);
});

test('buildForm hands each form it has filled over to its sections', () => {
    const handed = [];
    const node = () => ({ append() {}, appendChild() {}, add() {}, classList: { add() {} }, addEventListener() {} });
    const scope = { settingsSpec: spec, settingValue: () => null, Option: class {}, document: { createElement: node }, whenTag: () => null,
        intoSections: (...args) => handed.push(args) };
    const el = node();
    pageFunctions(pageText('index.html'), ['buildForm'], scope).buildForm(el, {}, 'agent-', null);
    assert.deepEqual(handed, [[el, 'agent-']]);
});
