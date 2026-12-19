// The Commands panel reads each param's input by name. A form's elements collection has members of its own
// (length, item, namedItem), and a param of one of those names must still be read from its input.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageText, pageFunctions } from './helpers/page_script.js';

const html = pageText('index.html');

// a form's elements as a browser has them: inputs by name, and the collection's own members, which win
function formOf(inputs) {
    const byName = new Map(inputs.map(input => [input.name, input]));
    const elements = {
        length: inputs.length,
        item: (i) => inputs[i] ?? null,
        namedItem: (name) => byName.get(name) ?? null,
    };
    for (const input of inputs) if (!(input.name in elements)) elements[input.name] = input;
    return { elements };
}
const text = (name, value) => ({ name, type: 'text', value });
const number = (name, value) => ({ name, type: 'number', value });

function runWith(command, inputs) {
    const sent = [];
    const form = formOf(inputs);
    const result = { hidden: true, classList: { add() {}, remove() {}, toggle() {} }, textContent: '' };
    const scope = {
        commandSpecs: { bot: [command] },
        selectedCommand: { bot: command.name },
        agentEl: (_name, part) => part === 'cmdForm' ? form : result,
        socket: { emit: (...args) => sent.push(args) },
        username: () => 'ADMIN',
    };
    pageFunctions(html, ['runCommand'], scope).runCommand('bot');
    return sent[0][2].params;
}

test('params named length, item or namedItem are read from their inputs', () => {
    const command = {
        name: 'buildWall',
        params: [
            { name: 'length', type: 'integer' },
            { name: 'item', type: 'string' },
            { name: 'namedItem', type: 'string' },
            { name: 'height', type: 'integer' },
        ],
    };
    const params = runWith(command, [number('length', '7'), text('item', 'cobblestone'), text('namedItem', 'x'), number('height', '3')]);
    assert.deepEqual(params, { length: 7, item: 'cobblestone', namedItem: 'x', height: 3 });
});

test('a target param named item keeps its kind', () => {
    const command = { name: 'compost', params: [{ name: 'item', type: 'Target', accepts: ['block_type'] }] };
    const params = runWith(command, [text('item', 'wheat_seeds '), { name: 'item__kind', type: 'hidden', value: 'block_type' }]);
    assert.deepEqual(params, { item: { block_type: 'wheat_seeds' } });
});
