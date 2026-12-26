import test from 'node:test';
import assert from 'node:assert/strict';
import { SkillLibrary } from '../src/agent/library/skill_library.js';
import SearchSkillsTool from '../src/agent/commands/tools/searchSkills.js';
import { Gemini } from '../src/models/gemini.js';
import { Examples } from '../src/utils/examples.js';
import { cosineSimilarity, isValidEmbedding } from '../src/utils/math.js';
import { wordOverlapScore } from '../src/utils/text.js';

test('SkillLibrary searches all loaded skill docs with word overlap when embeddings are disabled or unsupported', async () => {
    const libraryNoEmbed = new SkillLibrary({}, null);
    await libraryNoEmbed.initSkillLibrary();

    const allDocs = await libraryNoEmbed.getAllSkillDocs();
    assert.ok(Array.isArray(allDocs) && allDocs.length > 10);

    const craftDocs = await libraryNoEmbed.getRelevantSkillDocs('craft a wooden pickaxe', 5);
    assert.match(craftDocs, /skills\.craftRecipe/);
    assert.match(craftDocs, /skills\.placeBlock/);

    const fullSelection = await libraryNoEmbed.getRelevantSkillDocs('craft a wooden pickaxe', -1);
    for (const doc of allDocs) {
        const fnName = doc.split('\n')[0];
        assert.ok(fullSelection.includes(fnName), `Expected select_num=-1 to include ${fnName}`);
    }

    const unsupportedProvider = {
        embed() {
            return Promise.reject(new Error('Embeddings are not supported by Claude.'));
        }
    };
    const libraryUnsupported = new SkillLibrary({}, unsupportedProvider);
    await libraryUnsupported.initSkillLibrary();
    assert.equal(libraryUnsupported.embedding_model, null);

    const tool = new SearchSkillsTool();
    const searchOutput = await tool.execute({ prompter: { skill_libary: libraryUnsupported } }, 'smelt iron ore in furnace', 5);
    assert.match(searchOutput, /skills\.smeltItem/);
});

test('SkillLibrary clears partial init embeddings and falls back cleanly on runtime embed errors', async () => {
    let initCalls = 0;
    const partialInitModel = {
        embed() {
            initCalls++;
            if (initCalls <= 3) return Promise.resolve([0.1, 0.2, 0.3]);
            return Promise.reject(new Error('Rate limit during skill initialization'));
        }
    };

    const libraryPartial = new SkillLibrary({}, partialInitModel);
    await libraryPartial.initSkillLibrary();
    assert.equal(libraryPartial.embedding_model, null);
    assert.deepEqual(libraryPartial.skill_docs_embeddings, {});

    const fallbackDocs = await libraryPartial.getRelevantSkillDocs('collect oak_log blocks', 5);
    assert.match(fallbackDocs, /skills\.collectBlock/);

    let failQuery = false;
    let queryEmbedCalls = 0;
    const vectorFor = (text) => (
        text.toLowerCase().includes('craft') ? [1, 0, 0] : [0, 1, 0]
    );
    const runtimeModel = {
        embedMany(texts) {
            return Promise.resolve(texts.map(vectorFor));
        },
        embed(text) {
            queryEmbedCalls++;
            if (failQuery) return Promise.reject(new Error('Transient network error'));
            return Promise.resolve(vectorFor(text));
        }
    };

    const libraryRuntime = new SkillLibrary({}, runtimeModel);
    await libraryRuntime.initSkillLibrary();

    // select_num = 0 should not invoke embed()
    const zeroSelection = await libraryRuntime.getRelevantSkillDocs('craft a wooden pickaxe', 0);
    assert.equal(queryEmbedCalls, 0);
    assert.match(zeroSelection, /skills\.placeBlock/);

    // Transient runtime embed() failure falls back to word overlap without throwing or permanently clearing the model
    failQuery = true;
    const transientDocs = await libraryRuntime.getRelevantSkillDocs('craft a wooden pickaxe', 5);
    assert.match(transientDocs, /skills\.craftRecipe/);
    assert.equal(libraryRuntime.embedding_model, runtimeModel);

    // Next call uses embeddings again once the provider recovers
    failQuery = false;
    const recoveredDocs = await libraryRuntime.getRelevantSkillDocs('craft a wooden pickaxe', 5);
    assert.match(recoveredDocs, /skills\.craftRecipe/);
    assert.equal(queryEmbedCalls, 2);
});

test('Examples handles undefined or malformed embedding models, multimodal turns, and preserves example order', async () => {
    const sampleExamples = [
        [
            { role: 'user', content: 'Player: jump in place' },
            { role: 'assistant', content: 'Jumping!' }
        ],
        [
            { role: 'user', content: 'Player: craft a wooden pickaxe' },
            { role: 'assistant', content: '!craftRecipe("wooden_pickaxe", 1)' }
        ]
    ];

    const examplesNoModel = new Examples(undefined, 1);
    assert.equal(examplesNoModel.model, null);
    await examplesNoModel.load(sampleExamples);

    const multimodalTurns = [
        {
            role: 'user',
            content: [
                { type: 'text', text: 'Player: craft a wooden pickaxe from these planks' },
                { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } }
            ]
        }
    ];
    const selected = await examplesNoModel.getRelevant(multimodalTurns);
    assert.equal(selected.length, 1);
    assert.equal(selected[0][1].content, '!craftRecipe("wooden_pickaxe", 1)');
    // Original loaded array order is not mutated in place
    assert.equal(examplesNoModel.examples[0][1].content, 'Jumping!');

    // Malformed non-numeric embedding responses fall back to word overlap instead of sorting on NaN
    const malformedModel = {
        embedMany(texts) {
            return Promise.resolve(texts.map(() => [{ values: [1, 0] }]));
        },
        embed() {
            return Promise.resolve([{ values: [1, 0] }]);
        }
    };
    const examplesMalformed = new Examples(malformedModel, 1);
    await examplesMalformed.load(sampleExamples);
    assert.equal(examplesMalformed.model, null);
    const fallbackSelected = await examplesMalformed.getRelevant([
        { role: 'user', content: 'Player: craft a wooden pickaxe' }
    ]);
    assert.equal(fallbackSelected[0][1].content, '!craftRecipe("wooden_pickaxe", 1)');
});

test('wordOverlapScore and cosineSimilarity stay bounded on empty, camelCase, repeated, and zero-norm inputs', () => {
    assert.equal(wordOverlapScore('', ''), 0);
    assert.equal(wordOverlapScore('123 !@#', '456 $%^'), 0);
    assert.equal(wordOverlapScore('wood wood wood', 'wood'), 1);
    assert.ok(wordOverlapScore('craftRecipe', 'skills.craftRecipe\n* Craft the given item.') > 0);
    assert.equal(
        wordOverlapScore('collect oak_log', 'skills.collectBlock * Collect oak_log blocks'),
        wordOverlapScore('skills.collectBlock * Collect oak_log blocks', 'collect oak_log')
    );

    assert.equal(cosineSimilarity([0, 0, 0], [1, 2, 3]), 0);
    assert.equal(isValidEmbedding([0.25, -0.5]), true);
    assert.equal(isValidEmbedding([]), false);
    assert.equal(isValidEmbedding([{ values: [0.25] }]), false);
});

test('Gemini.embed unwraps ContentEmbedding.values into a numeric vector and rejects missing embeddings', async () => {
    const gemini = Object.create(Gemini.prototype);
    gemini.model_name = 'gemini-embedding-001';
    let capturedRequest = null;
    gemini.genAI = {
        models: {
            embedContent(req) {
                capturedRequest = req;
                return Promise.resolve({
                    embeddings: [{ values: [0.125, -0.5, 0.75] }]
                });
            }
        }
    };

    const vec = await gemini.embed('craft a pickaxe');
    assert.deepEqual(vec, [0.125, -0.5, 0.75]);
    assert.equal(isValidEmbedding(vec), true);
    assert.equal(capturedRequest.model, 'gemini-embedding-001');
    assert.equal(capturedRequest.contents, 'craft a pickaxe');

    gemini.genAI.models.embedContent = () => Promise.resolve({ embeddings: [{}] });
    await assert.rejects(() => gemini.embed('craft a pickaxe'), /Gemini returned no embedding/);
});

test('a usage limit at the start puts embeddings off, and does not switch them off', async t => {
    t.mock.method(console, 'warn', () => {});
    t.mock.method(console, 'log', () => {});
    let full = true, asked = 0;
    const vectorFor = text => (/iron/.test(text) ? [1, 0] : [0, 1]);
    const model = { embed(text) {
        asked++;
        return full ? Promise.reject(Object.assign(new Error('Model usage budget reached'), { code: 'budget_exhausted' })) : Promise.resolve(vectorFor(text));
    } };
    const turns = text => [{ role: 'user', content: `Sam: ${text}` }];
    const examples = new Examples(model, 1), library = new SkillLibrary({}, model);
    await examples.load([turns('dig up the metal, iron'), turns('ore ore ore')]);
    await library.initSkillLibrary();
    assert.deepEqual(await examples.getRelevant(turns('iron ore ore')), [turns('ore ore ore')], 'by words for now');
    assert.match(await library.getRelevantSkillDocs('craft a wooden pickaxe', 5), /skills\.craftRecipe/);
    full = false;
    assert.deepEqual(await examples.getRelevant(turns('iron ore ore')), [turns('dig up the metal, iron')], 'by meaning again');
    await library.getRelevantSkillDocs('iron', 5);
    assert.equal(Object.keys(library.skill_docs_embeddings).length, library.skill_docs.length);
    asked = 0;
    await examples.getRelevant(turns('iron'));
    await library.getRelevantSkillDocs('iron', 5);
    assert.equal(asked, 2, 'the texts themselves are asked for once');
});
