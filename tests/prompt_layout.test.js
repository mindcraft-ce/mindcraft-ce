// A request is laid out the same way for every model: the template without the parts that change each turn as
// the system prompt, then the conversation, then those parts, filled in, as one fresh block.
import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutPrompt, freshParts, withFresh, FRESH_HEADING } from '../src/models/prompt_layout.js';

const NOTE = /^\(What changes from turn to turn is given at the end of the conversation, under CURRENT STATE\.\)$/;

test('the parts that change leave the system prompt, and the note takes the first one\'s place', () => {
    const { system, fresh } = layoutPrompt('RULES\n$COMMAND_DOCS\n$SELF_PROMPT\n$MEMORY\n$STATS\n$TOPOGRAPHY\n$TOPO_GUIDE\n$INVENTORY\n$EXAMPLES\nBegin:');
    const lines = system.split('\n');
    assert.deepEqual(lines.slice(0, 3), ['RULES', '$COMMAND_DOCS', '$SELF_PROMPT'], 'the goal and the command docs stay');
    assert.match(lines[3], NOTE);
    assert.deepEqual(lines.slice(4), ['$TOPO_GUIDE', 'Begin:'], 'the map guide stays; the other lines of changing parts go');
    assert.deepEqual(fresh, ['$STATS', '$TOPOGRAPHY', '$INVENTORY', '$MEMORY', '$EXAMPLES'], 'the state first, then the rest');
});

test('a changing part among other text is taken out of the line, and the line stays', () => {
    const { system } = layoutPrompt('<context>\n    Memory: \'$MEMORY\' and $STATS\n    $INVENTORY\n</context>');
    const lines = system.split('\n');
    assert.equal(lines.length, 3, 'the line of the inventory alone goes');
    assert.match(lines[1], /^ {4}Memory: '\(What changes .*\)' and $/);
});

test('a template with no changing part is left as it is', () => {
    assert.deepEqual(layoutPrompt('You are $NAME.\n$SELF_PROMPT\nBegin:'), { system: 'You are $NAME.\n$SELF_PROMPT\nBegin:', fresh: [] });
    assert.deepEqual(layoutPrompt(undefined), { system: '', fresh: [] });
});

test('a part kept stays in the system prompt; a placeholder is matched whole', () => {
    const { system, fresh } = layoutPrompt('A\n$EXAMPLES\n$MEMORY\n$TOPO_GUIDE', { keep: ['$EXAMPLES'] });
    assert.equal(system.split('\n')[1], '$EXAMPLES');
    assert.deepEqual(fresh, ['$MEMORY']);
});

test('the parts of several lists come once each, in the fresh block\'s order', () => {
    assert.deepEqual(freshParts(['$MEMORY', '$TOPOGRAPHY'], ['$STATS', '$INVENTORY', '$MEMORY']),
        ['$STATS', '$TOPOGRAPHY', '$INVENTORY', '$MEMORY']);
});

test('the fresh block gives each part as read this turn, labelled where it needs it, after the conversation', async () => {
    const conversation = [{ role: 'user', content: 'Steve: hi' }];
    const read = { '$STATS': 'STATS hp 20', '$INVENTORY': '  ', '$MEMORY': 'met Steve' };
    const sent = await withFresh(conversation, ['$STATS', '$INVENTORY', '$MEMORY'], placeholder => Promise.resolve(read[placeholder]));
    assert.equal(sent.length, 2);
    assert.equal(sent[0], conversation[0], 'the conversation is left as it is');
    assert.equal(sent[1].content, `${FRESH_HEADING}\nSTATS hp 20\nSummarized memory: 'met Steve'`, 'an empty part is left out');
});

test('before the bot is in the world its state is not read, and the other parts still come', async () => {
    const asked = [];
    const fill = placeholder => { asked.push(placeholder); return Promise.resolve('text'); };
    const sent = await withFresh([], ['$STATS', '$TOPOGRAPHY', '$MEMORY'], fill, { inWorld: false });
    assert.deepEqual(asked, ['$MEMORY']);
    assert.equal(sent.length, 1);
    const none = await withFresh([], ['$STATS'], fill, { inWorld: false });
    assert.deepEqual(none, [], 'nothing to give: no fresh block');
});
