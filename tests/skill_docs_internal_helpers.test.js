// SPDX-License-Identifier: CC0-1.0
// The skill docs the model reads are taken from the /** ... **/ block inside each exported function of
// skills.js and world.js. Helpers that modes and other skills call (the bot's air, where it died, whether a
// block holds water) are not skills to call from generated code, and are kept out of the docs. A block closed
// the ordinary way, with */, is not a skill doc: it would be read on into the function's own source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { getSkillDocs, getSkillSignatures } from '../src/agent/library/index.js';

const HELPERS = ['skills.rememberDeaths', 'skills.nearRecentDeath', 'skills.nearlyDrowned', 'skills.ownAir',
    'skills.isWaterBlock', 'skills.waterOpensAbove', 'skills.waterDepthAbove',
    'world.isEntityType', 'world.isClearPath', 'world.isEasyPath'];

test('internal helpers are not in the skill docs', () => {
    const names = getSkillDocs().map(doc => doc.split('\n')[0]);
    for (const helper of HELPERS) assert.ok(!names.includes(helper), `${helper} is not published`);
    for (const helper of HELPERS) assert.equal(getSkillSignatures()[helper], undefined, `${helper} has no signature`);
});

test('every published skill has a description, not its own source', () => {
    for (const doc of getSkillDocs()) {
        const [name, ...rest] = doc.split('\n');
        assert.doesNotMatch(rest.join('\n'), /^(async )?function /m, `${name} is described by its source`);
        assert.ok(rest.join('').trim().length > 0, `${name} has a description`);
    }
});

test('the tool skills are described, and fightArchers documents its stay parameter', () => {
    const docs = getSkillDocs();
    const doc = name => docs.find(entry => entry.split('\n')[0] === name) ?? '';
    assert.match(doc('skills.useToolOn'), /@param \{string\} toolName/);
    assert.match(doc('skills.useToolOnBlock'), /@param \{Block\} block/);
    assert.match(doc('skills.fightArchers'), /@param \{boolean\} stay/);
});

test('craftRecipe says its count is of crafts, not of the items they make', () => {
    const doc = getSkillDocs().find(entry => entry.split('\n')[0] === 'skills.craftRecipe') ?? '';
    assert.match(doc, /@param \{number\} num, the number of times to craft the recipe/);
});
