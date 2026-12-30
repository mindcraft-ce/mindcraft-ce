// A generated tool lives as long as the running bot, and generateAugment's description tells the model so.
import test from 'node:test';
import assert from 'node:assert/strict';
import GenerateAugment from '../src/agent/commands/tools/generateAugment.js';

test('generateAugment says that what it makes is gone at a restart', () => {
    const { description } = new GenerateAugment();
    assert.doesNotMatch(description, /saved/i);
    assert.match(description, /restart/);
});
