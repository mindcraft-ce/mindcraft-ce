// The Activity section of an agent's card (src/mindcraft/public/panels.js): how a line of the live log reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { panels, text } from '../helpers/panels.js';

const NAMES = ['lineHTML', 'lineParts'];
const scope = { argumentsText: args => JSON.stringify(args ?? {}) };

test('a tool call reads as its name, what it was given, how it went and what it answered', () => {
    const { lineHTML } = panels(NAMES, scope);
    const line = { id: 'a.1', at: 0, type: 'tool', name: 'digDown', args: { distance: 3 }, status: 'running' };
    assert.match(text(lineHTML('Andy', line)), /digDown {"distance":3} running…$/);
    assert.match(text(lineHTML('Andy', { ...line, status: 'ok', text: 'Dug down 3.', ms: 2300 })), /digDown {"distance":3} 2\.3 s Dug down 3\.$/);
    assert.match(text(lineHTML('Andy', { ...line, status: 'failed', text: 'Lava.', ms: 5 })), /failed Lava\.$/);
});

test('what was said, thought and woken say who, and nobody\'s words are markup', () => {
    const { lineHTML } = panels(NAMES, scope);
    const read = line => text(lineHTML('Andy', { id: 'x"y', at: 0, ...line })).replace(/^[\d: APM\u202f]+/, '');
    assert.equal(read({ type: 'heard', from: 'Steve', text: 'hi <b>' }), 'Steve hi <b>');
    assert.equal(read({ type: 'said', to: 'Bea', text: 'hello' }), 'said to Bea hello');
    assert.equal(read({ type: 'thought', by: 'brain', text: 'wood first' }), 'Brain wood first');
    assert.equal(read({ type: 'job', status: 'done', text: 'Get wood' }), 'job done Get wood');
    assert.doesNotMatch(lineHTML('Andy', { id: 'x"y', at: 0, type: 'heard', from: '<i>', text: '<b>' }), /<i>|<b>\s*<\/span>|"x"y"/);
});

test('a page that was cut off asks again for the logs that are open', () => {
    const on = {}, asked = [];
    const botLines = { Andy: new Map(), Bea: new Map() };
    const nothing = () => {};
    const { startPanels } = panels(['startPanels'], { botLines, socket: { on: (name, fn) => { on[name] = fn; } }, loadLog: n => asked.push(n),
        isPanelOpen: (n, key) => n === 'Andy' && key === 'log', onPanelState: nothing, onBotLine: nothing, startMaps: nothing, startRoutes: nothing, startSetup: nothing });
    startPanels();
    on.connect();
    assert.deepEqual(asked, ['Andy']);
});
