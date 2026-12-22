import test from 'node:test';
import assert from 'node:assert/strict';
import { extractEmbeddingVector } from '../src/models/gemini.js';

test('extracts numeric values from Gemini embedding wrapper', () => {
    assert.deepEqual(extractEmbeddingVector({embeddings: [{values: [0.1, -0.2, 0.3]}]}), [0.1, -0.2, 0.3]);
});
test('rejects missing or non-numeric Gemini embedding values clearly', () => {
    assert.throws(() => extractEmbeddingVector({embeddings: []}), /numeric embedding vector/);
    assert.throws(() => extractEmbeddingVector({embeddings: [{values: [{value: 1}]}]}), /numeric embedding vector/);
});
