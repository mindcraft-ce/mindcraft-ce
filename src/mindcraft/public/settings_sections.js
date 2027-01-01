// The settings of a bot in sections, in both forms of the MindServer page (a new agent, and a bot's settings): each under
// the thing it is about, with a search over all of them and a filter for those that are not at their default.
//
// Some sections have a switch in their head (`parent`): a setting that the rest of the section does nothing without. While
// it is off the rest is put away, and only a search or the filter shows it.
/* global esc, byId, settingsSpec, settingValue, readForm, originalSettings, createProfile */

// Every setting with a field in the forms is in one section, and in one alone (tests/page/page_settings_sections.test.js).
// A setting that comes with a merge and is not listed yet is shown under Other.
const SETTING_SECTIONS = [
    { id: 'rules', title: 'Rules and memory', about: 'What it may know and do, and what it remembers of the world',
        keys: ['fair_play', 'fair_play_custom', 'world_memory', 'smelting', 'blocked_actions', 'restrict_to_inventory'] },
    { id: 'told', title: 'What the model is told', about: 'What is added to the words its models read',
        keys: ['owner_notes', 'situation'] },
    { id: 'brain', title: 'Brain', about: 'Planning and goals over the model that does the work', parent: 'use_brain_agent', value: true,
        keys: ['use_rp_agent', 'brain_model', 'task_model', 'brain_check_in_seconds'] },
    { id: 'map', title: 'Map service', about: 'Cartography, a map program beside the bot', parent: 'cartography_enabled', value: true,
        keys: ['cartography_service_url', 'cartography_token', 'topography_perception', 'topography_seen_only', 'topography_feed',
            'topography_far_line', 'topography_routing', 'topography_handback', 'topography_max_chars', 'topography_render_chunks',
            'topography_perception_materials', 'topography_perception_timeout_ms', 'topography_debug'] },
    { id: 'chat', title: 'Chat and speech', about: 'Whom it listens to, and how much it says',
        keys: ['only_chat_with', 'listen_cooldown', 'chat_ingame', 'chat_bot_messages', 'max_ingame_chat_chars', 'narrate_behavior',
            'tool_narration', 'tool_narration_every', 'tool_narration_max_silence_seconds', 'speak', 'language'] },
    { id: 'vision', title: 'Pictures and building', about: 'What Enable Vision takes, and the tools for building',
        keys: ['native_vision', 'max_context_images', 'vision_image_width', 'vision_image_height', 'vision_image_quality',
            'building_tools', 'max_context_building_inspections'] },
    { id: 'models', title: 'Models and prompts', about: 'Which model does what, and what goes into a request',
        keys: ['use_function_calling', 'rp_model', 'model_selection', 'decisions', 'prompt_format', 'prompt_caching', 'max_messages',
            'max_memory_chars', 'num_examples', 'relevant_docs_count', 'show_command_syntax', 'andy_data_sharing'] },
    { id: 'limits', title: 'Limits and cost', about: 'What a bot may spend, and when it gives up',
        keys: ['usage_budget', 'model_pricing', 'request_timeout_seconds', 'agent_max_steps', 'agent_max_tool_calls', 'max_tool_calls_per_response',
            'max_commands', 'code_timeout_mins'] },
    { id: 'records', title: 'Watching and records', about: 'What you see of it here, and what is written down',
        keys: ['live_log', 'pause_before_tools', 'render_bot_view', 'log_level', 'log_module_levels', 'log_all_prompts'] },
    { id: 'server', title: 'Server and start', about: 'How it joins, and what it starts with',
        keys: ['minecraft_version', 'auth', 'world_id', 'spawn_timeout', 'load_memory', 'bot_view_distance', 'block_place_delay',
            'extra_modules'] },
];

// What a setting does nothing without: another setting, with the value it has to have (`is`) or must not have (`not`).
// `met` is for what no one value says: it is handed what gives each setting's value. `why` is said in place of the usual
// words, where it is worse than nothing or where those don't fit. A section's parent goes for all in it, besides these.
const SETTING_NEEDS = {
    use_brain_agent: [{ key: 'use_function_calling', is: true, why: 'The bot can\'t start with use_brain_agent on while use_function_calling is off' }],
    fair_play_custom: [{ key: 'fair_play', is: 'custom' }],
    situation: [{ key: 'use_function_calling', is: true, why: 'With text commands, works only where the profile\'s prompt has $SITUATION in it' }],
    native_vision: [{ key: 'allow_vision', is: true }, { key: 'fair_play', not: 'strict' },
        // the camera's rule (src/agent/fairplay/vision_rule.js)
        { key: 'fair_play_custom', met: valueOf => valueOf('fair_play') !== 'custom' || valueOf('fair_play_custom')?.sight === 'all',
            why: 'Does nothing under custom fair play unless fair_play_custom has "sight": "all"' }],
    max_context_images: [{ key: 'native_vision', is: true }],
    vision_image_width: [{ key: 'native_vision', is: true }],
    vision_image_height: [{ key: 'native_vision', is: true }],
    vision_image_quality: [{ key: 'native_vision', is: true }],
    max_context_building_inspections: [{ key: 'building_tools', is: true }],
    relevant_docs_count: [{ key: 'allow_insecure_coding', is: true }],
    code_timeout_mins: [{ key: 'allow_insecure_coding', is: true }],
    topography_far_line: [{ key: 'topography_perception', is: true }],
    topography_max_chars: [{ key: 'topography_perception', is: true }],
    topography_render_chunks: [{ key: 'topography_perception', is: true }],
    topography_perception_materials: [{ key: 'topography_perception', is: true }],
    topography_perception_timeout_ms: [{ key: 'topography_perception', is: true }],
    tool_narration_every: [{ key: 'tool_narration', is: 'periodic' }],
    tool_narration_max_silence_seconds: [{ key: 'tool_narration', is: 'periodic' }],
};

// Settings that decide over others here, and that a bot's profile can set too: the profile's value is the one that counts.
const PROFILE_DECIDES = ['fair_play', 'fair_play_custom', 'use_function_calling', 'use_brain_agent', 'cartography_enabled',
    'topography_perception', 'native_vision', 'building_tools', 'tool_narration'];

// ---- what holds, worked out from the values in a form ----

/** What a profile makes of a setting where that decides, as the form would show it, or null when it says nothing of it. */
function profileSays(profile, key) {
    return PROFILE_DECIDES.includes(key) && (profile?.[key] ?? null) !== null ? settingValue(profile, key) : null;
}
/** The value a setting comes to: its profile's where that decides, or the form's. */
const settingInForce = (values, profile, key) => profileSays(profile, key) ?? values[key];
/** Whether a section with a parent is in use. One without always is. */
function sectionInUse(section, values, profile) {
    return !section.parent || settingInForce(values, profile, section.parent) === section.value;
}
const sameSetting = (a, b) => {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameSetting(a[key], b[key]));
};
/** Whether a setting is not at its default. One whose text can't be read (it has no value) counts. */
function settingChanged(values, key) {
    return !Object.hasOwn(values, key) || !sameSetting(values[key], settingsSpec[key].default);
}
/**
 * Why a setting does nothing as things stand, or ''. One that is off, or was left at its default when it is no switch,
 * has nothing to say.
 */
function settingIdle(values, profile, key, section = null) {
    const own = profileSays(profile, key);
    const held = own === null ? values : { ...values, [key]: own };
    if (settingsSpec[key].type === 'boolean' ? held[key] !== true : !settingChanged(held, key)) return '';
    const needs = [...(section?.parent ? [{ key: section.parent, is: section.value }] : []), ...(SETTING_NEEDS[key] ?? [])];
    const missing = needs.find(need => {
        if (need.met) return !need.met(name => settingInForce(values, profile, name));
        const value = settingInForce(values, profile, need.key);
        return Object.hasOwn(need, 'not') ? value === need.not : value !== need.is;
    });
    if (!missing) return '';
    if (missing.why) return missing.why;
    if (missing.is === true) return `Does nothing while ${missing.key} is off`;
    return Object.hasOwn(missing, 'not') ? `Does nothing while ${missing.key} is ${missing.not}` : `Does nothing unless ${missing.key} is ${missing.is}`;
}

// ---- finding a setting ----

const plainWords = text => String(text ?? '').toLowerCase().replace(/_/g, ' ');
/** Whether each word of what was typed is somewhere in the texts. */
function settingFound(typed, ...texts) {
    const all = texts.map(plainWords).join(' ');
    return plainWords(typed).split(/\s+/).every(word => all.includes(word));
}

// ---- the two forms ----

// By the prefix of its fields. `box` holds the fields, `open` the sections the user has open, `drawn` the sections as they
// are in the form, each with its element and its rows. `found` is what the search or the filter has shown since it was
// last changed: that stays in view, or a field would be gone from under the cursor once what is in it is the default
const SECTION_FORMS = {
    'create-': { box: 'createFields', form: 'createForm', fields: 'createProfileFields', open: new Set(), found: new Set(), drawn: [],
        profile: () => createProfile },
    'agent-': { box: 'settingsFields', form: 'agentSettingsForm', fields: 'profileFields', open: new Set(), found: new Set(), drawn: [],
        profile: () => originalSettings?.profile },
};
const PROFILE_SECTION = { id: 'profile', title: 'Its profile\'s models', about: 'Models for other uses, and how requests are made', keys: [] };

function sectionElement(prefix, section) {
    const el = document.createElement('section');
    el.className = 'settings-section';
    const body = `${prefix}section-${section.id}`;
    el.innerHTML = `<div class="section-head">
            <button type="button" class="section-open" aria-expanded="false" aria-controls="${body}"><span class="section-title">${esc(section.title)}</span>
                <span class="section-about">${esc(section.about)}</span></button>
            <span class="section-count"></span><span class="section-control"></span></div>
        <p class="section-note warn" hidden></p>
        <div class="section-body" id="${body}" hidden><p class="section-note rest" hidden></p></div>`;
    el.querySelector('.section-open').addEventListener('click', () => {
        const { open } = SECTION_FORMS[prefix];
        if (!open.delete(section.id)) open.add(section.id);
        drawSections(prefix);
    });
    return el;
}

/** Puts the fields buildForm has made into their sections. Called at its end, and so each time a form is filled afresh. */
function intoSections(form, prefix) {
    const made = SECTION_FORMS[prefix];
    if (!made || form.id !== made.form) return;
    const rowOf = key => byId(prefix + key)?.closest('.setting');
    const rows = new Map(Object.keys(settingsSpec).map(key => [key, rowOf(key)]).filter(([, row]) => row && form.contains(row)));
    const listed = new Set(SETTING_SECTIONS.flatMap(section => [section.parent, ...section.keys]));
    const others = [...rows.keys()].filter(key => !listed.has(key));
    const sections = others.length ? [...SETTING_SECTIONS, { id: 'other', title: 'Other', about: '', keys: others }] : SETTING_SECTIONS;
    form.className = 'settings-sections';
    made.found.clear();
    made.drawn = sections.map(section => {
        const el = sectionElement(prefix, section);
        const control = el.querySelector('.section-control');
        const grid = document.createElement('div');
        grid.className = 'settings-form';
        el.querySelector('.section-body').append(grid);
        const parent = rows.get(section.parent);
        if (parent) {
            control.append(...parent.childNodes); // its name, its mark and its field, which the form goes on reading by its id
            parent.remove();
        }
        const own = section.keys.filter(key => rows.has(key));
        for (const key of own) grid.append(rows.get(key));
        return { section, el, rows: own.map(key => ({ key, row: rows.get(key) })) };
    });
    form.replaceChildren(...made.drawn.map(({ el }) => el));
    drawSections(prefix);
}

function onSectionField(prefix, target) {
    const made = SECTION_FORMS[prefix];
    if (target === made.search || target === made.only) made.found.clear();
    drawSections(prefix);
}

/** Shows the sections as the form stands: what is on, what is not at its default, what does nothing, and what the search leaves. */
function drawSections(prefix) {
    const made = SECTION_FORMS[prefix];
    if (!made?.drawn.length) return;
    const values = readForm(prefix), profile = made.profile();
    const typed = made.search?.value.trim() ?? '', only_changed = made.only?.checked === true;
    const filtered = typed !== '' || only_changed;
    let shown = 0;
    const stays = (el, matches) => {
        if (matches) made.found.add(el);
        return made.found.has(el);
    };

    const drawOne = ({ section, el, rows }, isChanged) => {
        const in_use = sectionInUse(section, values, profile);
        const whole = typed !== '' && settingFound(typed, section.title);
        const parent_shown = filtered && !!section.parent && stays(el, (!only_changed || isChanged(section.parent))
            && (whole || settingFound(typed, section.parent, settingsSpec[section.parent].description)));
        let rows_shown = 0, changed = section.parent && isChanged(section.parent) ? 1 : 0;
        for (const { key, row } of rows) {
            const is_changed = isChanged(key, row);
            if (is_changed) changed++;
            const label = row.querySelector('label');
            row.hidden = filtered ? !stays(row, (!only_changed || is_changed) && (whole || settingFound(typed, label.textContent, label.title))) : !in_use;
            if (!row.hidden) rows_shown++;
            row.classList.toggle('changed', is_changed);
            drawIdle(row, settingsSpec[key] ? settingIdle(values, profile, key, section) : '');
        }
        el.hidden = filtered && !rows_shown && !parent_shown;
        if (!el.hidden) shown++;
        // what the user has to know of the switch in the head is said with the section shut too
        const own = section.parent ? profileSays(profile, section.parent) : null;
        const warnings = [settingsSpec[section.parent] ? settingIdle(values, profile, section.parent) : '',
            own === null || own === values[section.parent] ? '' : `Its profile sets ${section.parent} to ${own}, which counts over this`];
        drawNote(el.querySelector('.section-note.warn'), warnings.filter(Boolean).join('. '));
        drawNote(el.querySelector('.section-note.rest'), filtered || in_use ? ''
            : `${rows.length} settings, for when ${section.parent} is on.`);
        const open = filtered ? rows_shown > 0 : made.open.has(section.id);
        const opener = el.querySelector('.section-open');
        opener.setAttribute('aria-expanded', String(open));
        opener.disabled = filtered;
        el.querySelector('.section-body').hidden = !open;
        el.querySelector('.section-count').textContent = changed ? `${changed} changed` : '';
    };

    for (const drawn of made.drawn) drawOne(drawn, key => settingChanged(values, key));
    // the profile's own fields are filled in by the page: an empty one is at its default
    if (made.profile_el) {
        const rows = [...byId(made.fields).querySelectorAll('.setting')].map(row => ({ key: '', row }));
        drawOne({ section: PROFILE_SECTION, el: made.profile_el, rows }, (_key, row) => row.querySelector('input').value.trim() !== '');
    }
    if (made.none) made.none.hidden = shown > 0;
}

function drawNote(note, words) {
    note.textContent = words;
    note.hidden = !words;
}

function drawIdle(row, why) {
    let note = row.querySelector('.setting-idle');
    if (!note && !why) return;
    if (!note) {
        note = document.createElement('small');
        note.className = 'setting-idle';
        row.append(note);
    }
    drawNote(note, why);
    row.classList.toggle('idle', !!why);
}

/** Called once by the page's script: the search over each form, and the section for what a profile holds. */
function startSettingsSections() {
    for (const [prefix, made] of Object.entries(SECTION_FORMS)) {
        const form = byId(made.form), box = byId(made.box);
        const bar = document.createElement('div');
        bar.className = 'settings-find';
        bar.innerHTML = `<input type="search" placeholder="Find a setting" aria-label="Find a setting" spellcheck="false" autocomplete="off">
            <label title="Only the settings that are not at their default, changed here or in settings.js, and the models its profile names"><span class="switch"><input type="checkbox"><span></span></span>Only changed</label>`;
        form.before(bar);
        [made.search, made.only] = bar.querySelectorAll('input');
        made.none = document.createElement('p');
        made.none.className = 'section-note';
        made.none.textContent = 'No setting like that.';
        made.none.hidden = true;
        const fields = byId(made.fields);
        made.profile_el = sectionElement(prefix, PROFILE_SECTION);
        fields.before(made.profile_el, made.none);
        made.profile_el.querySelector('.section-body').append(fields);
        // a field of the few on top counts too: some settings do nothing without one of those
        for (const event of ['input', 'change']) box.addEventListener(event, ({ target }) => onSectionField(prefix, target));
        // a form that is opened again starts with all of its sections in view and shut
        box.closest('dialog').addEventListener('close', () => {
            made.search.value = '';
            made.only.checked = false;
            made.open.clear();
            made.found.clear();
        });
    }
}
