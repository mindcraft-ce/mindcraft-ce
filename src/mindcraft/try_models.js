// The MindServer page's "Test" button: tries the models that settings name, saved or not, with one small request each
// (src/models/model_test.js). It happens when a person asks for it and at no other time, since the requests cost what
// requests cost.
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { knownSecrets, scrubber } from '../utils/secrets.js';
import { modelsOf } from './setup_check.js';

const SCRIPT = fileURLToPath(new URL('../process/model_test.js', import.meta.url));
const EACH_MS = 60000;

/**
 * @param {object} settings - a bot's, with its profile, as they stand in the form
 * @param {object} [options]
 * @param {object} [options.defaults] - what the profile gets for the keys it leaves out
 * @param {string} [options.script] - the process that asks; a test has one of its own
 * @returns {Promise<object[]>} for each different model, the settings that name it and what came of it (testModel's
 *   answer). An embedding model is left out: it answers no requests of this kind
 */
export async function tryModels(settings, { defaults = {}, script = SCRIPT, eachMs = EACH_MS } = {}) {
    const clean = scrubber(knownSecrets(settings));
    const tried = new Map(); // one entry for each different model, by how it is given
    for (const { role, setting, given, api, model, error } of modelsOf(settings, defaults)) {
        if (role === 'embedding') continue;
        const key = JSON.stringify(given);
        if (tried.has(key)) tried.get(key).settings.push(setting);
        else tried.set(key, { settings: [setting], given, name: error ? String(given?.model ?? given) : [api, model].filter(Boolean).join('/'), error: error ?? null });
    }
    const entries = [...tried.values()], waiting = entries.filter(entry => !entry.error);
    if (waiting.length) {
        const env = { ...process.env };
        delete env.MINDCRAFT_CONTROL_TOKEN;
        const child = fork(script, [], { env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
        let last = '';
        child.stderr.on('data', data => { last = (last + data).slice(-2000); });
        await new Promise(resolve => {
            const timer = setTimeout(() => child.kill('SIGKILL'), eachMs * waiting.length);
            child.on('message', ({ setting, ...result }) => Object.assign(waiting.find(entry => entry.settings[0] === setting) ?? {}, result));
            child.on('error', error => { last = error.message; clearTimeout(timer); resolve(); });
            child.on('exit', () => { clearTimeout(timer); resolve(); });
            child.send({ settings, models: waiting.map(({ settings: [setting], given }) => ({ setting, given })) });
        });
        for (const entry of waiting) if (entry.answered === undefined) entry.error = `The test ended without an answer. ${last.trim().split('\n').at(-1) ?? ''}`.trim();
    }
    // what a provider said is shown with no key in it, and how the model was given (it can hold one) not at all
    return entries.map(({ settings: names, name, answered = false, tool = null, text = '', ms = 0, cost = null, tokens = 0, error }) =>
        ({ settings: names, name: clean(name), answered, tool, text: clean(text), ms, cost, tokens, error: error && clean(String(error)).slice(0, 500) }));
}
