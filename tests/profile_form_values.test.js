// The profile fields of the settings and create dialogs are text, and what a profile holds is not always text:
// `"embedding": false` means no embedding model. A field nobody touched keeps the value it was filled with.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageText, pageFunctions } from './helpers/page_script.js';

const html = pageText('index.html');
const fields = [{ key: 'model', type: 'model' }, { key: 'code_model', type: 'model' }, { key: 'vision_model', type: 'model' },
    { key: 'embedding', type: 'model' }, { key: 'cooldown', type: 'number' }];
const asText = value => (value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value));

const dialogs = {
    settings: { prefix: 'profile-', reader: 'readProfileForm' },
    create: { prefix: 'new-', reader: 'readCreateProfile' },
};

// a dialog filled with `profile`, the way the page fills it
function dialogWith({ prefix, reader }, profile) {
    const inputs = { [prefix + 'name']: { value: profile.name } };
    for (const { key } of fields) inputs[prefix + key] = { value: asText(profile[key]) };
    const scope = { originalSettings: { profile }, profileDefaults: {}, createProfile: profile, createDefaults: {},
        PROFILE_FIELDS: fields, PROFILE_PROMPTS: [], createFields: () => fields, asText, byId: id => inputs[id] ?? null };
    const { [reader]: read } = pageFunctions(html, ['readProfileFields', reader], scope);
    return { read, type: (key, text) => { inputs[prefix + key].value = text; } };
}

for (const [name, dialog] of Object.entries(dialogs)) {
    test(`${name} dialog: an untouched profile comes back as it was`, () => {
        const profile = { name: 'andy', model: 'one', code_model: { api: 'x', model: 'y' }, embedding: false, cooldown: 5 };
        assert.deepEqual(dialogWith(dialog, profile).read(), profile);
    });

    test(`${name} dialog: "false" typed for the embedding model is no embedding model`, () => {
        const form = dialogWith(dialog, { name: 'andy', model: 'one', embedding: 'openai' });
        form.type('embedding', 'false');
        assert.equal(form.read().embedding, false);
    });

    test(`${name} dialog: edited fields are read by their type, and a cleared one is left out`, () => {
        const form = dialogWith(dialog, { name: 'andy', model: 'one', code_model: 'two', embedding: false });
        form.type('embedding', 'openai');
        form.type('vision_model', '{"api": "x", "model": "y"}');
        form.type('cooldown', '20');
        form.type('code_model', '');
        assert.deepEqual(form.read(), { name: 'andy', model: 'one', embedding: 'openai', vision_model: { api: 'x', model: 'y' }, cooldown: 20 });
    });
}
