import { readdirSync, readFileSync } from 'fs';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

// Discover the model classes in this directory without loading them. Each model class declares
// `static prefix = '<api>'`, which is read from its file's text; the file, and the provider library it
// imports, is loaded only when a model of that api is made. A bot uses one or two providers, and loading every
// provider's library in each bot process costs far more memory and start-up time than the bot needs.
const providerFiles = readdirSync(__dirname)
    .filter(f => f.endsWith('.js') && f !== '_model_map.js' && f !== 'prompter.js')
    .map(f => path.join(__dirname, f));
const PREFIX = /static\s+prefix\s*=\s*['"]([^'"]+)['"]/g;
const apiFiles = Object.create(null);
for (const file of providerFiles) {
    for (const [, prefix] of readFileSync(file, 'utf8').matchAll(PREFIX)) apiFiles[prefix] ??= file;
}

// The classes loaded so far, by prefix.
const apiMap = Object.create(null);

// Loads a provider's file, synchronously (require of an ES module), and keeps every model class it exports.
function loadFile(file) {
    try {
        const mod = require(file);
        for (const exported of Object.values(mod)) {
            if (typeof exported === 'function' && Object.prototype.hasOwnProperty.call(exported, 'prefix')) {
                const prefix = exported.prefix;
                if (typeof prefix === 'string' && prefix.length > 0) {
                    apiMap[prefix] = exported;
                    apiFiles[prefix] ??= file;
                }
            }
        }
    } catch (e) {
        console.warn('Failed to load model module:', path.basename(file), e?.message || e);
    }
}

// Whether a model class for this api was found, loaded or not.
const foundAPI = api => Boolean(api && (apiFiles[api] || apiMap[api]));

// Whether there is a model class for this api. A name not found in the files' text may still be a class that
// sets its prefix another way: then every provider file is loaded once, to look.
let allLoaded = false;
function knownAPI(api) {
    if (!api) return false;
    if (foundAPI(api)) return true;
    if (!allLoaded) {
        allLoaded = true;
        for (const file of providerFiles) loadFile(file);
    }
    return Boolean(apiMap[api]);
}

// The model class for an api, loaded the first time it is asked for.
function classOf(api) {
    if (!apiMap[api] && apiFiles[api]) loadFile(apiFiles[api]);
    return apiMap[api];
}

const apiAliases = {
    local: 'ollama',
    ollamacloud: 'ollama_cloud',
    'ollama-cloud': 'ollama_cloud',
};

export function selectAPI(profile) {
    if (typeof profile === 'string' || profile instanceof String) {
        profile = {model: profile};
    }
    if (profile.api) profile.api = apiAliases[profile.api] || profile.api;
    const modelPrefix = profile.model?.split('/')[0];
    const prefixAPI = apiAliases[modelPrefix] || modelPrefix;
    if (!profile.api) {
        // Match a whole provider name, so ollama_cloud cannot resolve to ollama.
        // A model named with a prefix ("ollama/...") names its api; a bare model name is only looked up.
        const named = profile.model?.includes('/');
        const api = (named ? knownAPI(prefixAPI) : foundAPI(prefixAPI)) ? prefixAPI : null;
        if (api) {
            profile.api = api;
        }
        else {
            // check for some common models that do not require prefixes
            if (profile.model?.includes('gpt') || profile.model?.includes('o1')|| profile.model?.includes('o3'))
                profile.api = 'openai';
            else if (profile.model?.includes('claude'))
                profile.api = 'anthropic';
            else if (profile.model?.includes('gemini'))
                profile.api = "google";
            else if (profile.model?.includes('grok'))
                profile.api = 'xai';
            else if (profile.model?.includes('mistral'))
                profile.api = 'mistral';
            else if (profile.model?.includes('deepseek'))
                profile.api = 'deepseek';
            else if (profile.model?.includes('qwen'))
                profile.api = 'qwen';
        }
        if (!profile.api) {
            throw new Error(`Unknown model: ${profile.model}`);
        }
    }
    if (!knownAPI(profile.api)) {
        throw new Error(`Unknown api: ${profile.api}`);
    }
    let model_name = profile.model;
    if (prefixAPI === profile.api) {
        model_name = profile.model.slice(modelPrefix.length).replace(/^\//, '');
    }
    profile.model = model_name === "" ? null : model_name; // if model is empty, set to null
    return profile;
}

export function createModel(profile) {
    if (profile.api) profile.api = apiAliases[profile.api] || profile.api;
    if (foundAPI(profile.model)) {
        // if the model value is an api (instead of a specific model name)
        // then set model to null so it uses the default model for that api
        profile.model = null;
    }
    const ModelClass = knownAPI(profile.api) ? classOf(profile.api) : null;
    if (!ModelClass) {
        throw new Error(`Unknown api: ${profile.api}`);
    }
    const model = new ModelClass(profile.model, profile.url, profile.params);
    // Capabilities describe this particular configured model, not the adapter.
    if (profile.capabilities) model.capabilities = profile.capabilities;
    return model;
}
