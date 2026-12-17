import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import nodeModule from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { selectAPI, createModel } from '../src/models/_model_map.js';

// Runs a script in a process of its own, with a hook that records every package it imports, and returns the
// packages and the script's last line of output.
function importsOf(body) {
    const map = JSON.stringify(pathToFileURL(path.resolve('src/models/_model_map.js')).href);
    const script = `
        import { registerHooks } from 'node:module';
        const packages = new Set();
        registerHooks({ resolve(specifier, context, next) {
            if (!specifier.startsWith('.') && !specifier.startsWith('node:') && !specifier.startsWith('file:'))
                packages.add(specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]);
            return next(specifier, context);
        } });
        const { selectAPI, createModel } = await import(${map});
        ${body}
        console.log(JSON.stringify([...packages]));
    `;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout.trim().split('\n').at(-1));
}

// The import hook needs Node 22.15 or later; on an older Node the tests that use it skip.
const noHooks = typeof nodeModule.registerHooks !== 'function' && 'needs module.registerHooks (Node 22.15 or later)';

const PROVIDER_LIBRARIES = ['openai', '@anthropic-ai/sdk', '@google/genai', '@mistralai/mistralai', 'groq-sdk',
    '@cerebras/cerebras_cloud_sdk', '@huggingface/inference', 'replicate'];

test('the model map loads no provider library until a model of that provider is made', { skip: noHooks }, () => {
    const loaded = importsOf(`selectAPI('gpt-4o'); selectAPI('anthropic/claude-x'); createModel(selectAPI('ollama/test'));`);
    assert.deepEqual(PROVIDER_LIBRARIES.filter(name => loaded.includes(name)), [],
        'naming a model loads nothing, and an ollama model needs none of these');
});

test('making a model loads its provider, and only its provider', { skip: noHooks }, () => {
    // LM Studio's adapter talks to it through the openai library, and needs no key.
    const loaded = importsOf(`createModel(selectAPI('lmstudio/some-model'));`);
    assert.ok(loaded.includes('openai'));
    assert.deepEqual(PROVIDER_LIBRARIES.filter(name => name !== 'openai' && loaded.includes(name)), []);
});

test('an unknown model or api throws without loading any provider library', { skip: noHooks }, () => {
    const loaded = importsOf(`
        for (const call of [() => selectAPI('nobody/model'), () => selectAPI({ api: 'nobody', model: 'x' }),
            () => createModel({ api: 'nobody', model: 'x' })]) {
            try { call(); } catch (error) { if (!/Unknown (api|model)/.test(error.message)) throw error; }
        }`);
    assert.deepEqual(PROVIDER_LIBRARIES.filter(name => loaded.includes(name)), []);
});

test('model names resolve to their api as before', () => {
    assert.deepEqual(selectAPI('ollama/llama3'), { model: 'llama3', api: 'ollama' });
    assert.deepEqual(selectAPI('local/llama3'), { model: 'llama3', api: 'ollama' }, 'an alias');
    assert.deepEqual(selectAPI('ollama_cloud/gpt-oss'), { model: 'gpt-oss', api: 'ollama_cloud' }, 'not ollama');
    assert.equal(selectAPI('gpt-4o').api, 'openai', 'a bare name by what it contains');
    assert.equal(selectAPI('claude-sonnet').api, 'anthropic');
    assert.equal(selectAPI({ api: 'replay', model: 'replay/x' }).model, 'x');
    assert.throws(() => selectAPI('nobody/model'), /Unknown api: nobody|Unknown model/);
    assert.throws(() => selectAPI('just-a-name'), /Unknown model: just-a-name/);
});

test('a model made by its api alone uses the api\'s default model', () => {
    const model = createModel(selectAPI('ollama'));
    assert.equal(model.constructor.prefix, 'ollama');
    assert.equal(model.model_name ?? null, null);
    assert.throws(() => createModel({ api: 'nobody', model: 'x' }), /Unknown api: nobody/);
});
