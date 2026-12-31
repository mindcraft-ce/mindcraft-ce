// The Map section (src/mindcraft/public/panels_map.js): the picture from the bot's memory, made into colors.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageFunctions, pageText } from '../helpers/page_script.js';
import { fromAbove } from '../../src/agent/memory/from_above.js';
import { openMemory } from '../../src/agent/memory/store.js';
import { tempDir } from '../helpers/temp_dir.js';

const colors = { grass_block: [100, 100, 100], water: [0, 0, 200] };

test('a picture reads back as it was sent, and only what was seen has a color, lighter going up and darker going down', async () => {
    const memory = openMemory({ baseDir: tempDir('page-map-'), scope: 'test/overworld' });
    for (const [z, y] of [[0, 64], [1, 65], [2, 63], [3, 63]]) memory.cells.write(0, y, z, 'grass_block');
    memory.cells.write(5, -20, 0, 'water');
    const { readPicture, mapPixels } = pageFunctions(pageText('panels_map.js'), ['readPicture', 'mapPixels'], { blockColor: name => colors[name] });
    const picture = readPicture(await fromAbove(memory, { x: 0, y: 64, z: 0 }, { radius: 16 }));
    const pixels = mapPixels(picture);
    const at = (x, z) => [...pixels.slice(4 * ((z + 16) * 33 + x + 16), 4 * ((z + 16) * 33 + x + 16) + 4)];
    assert.deepEqual([at(0, 0), at(0, 1), at(0, 2), at(0, 3)], [[100, 100, 100, 255], [112, 112, 112, 255], [82, 82, 82, 255], [100, 100, 100, 255]]);
    assert.deepEqual(at(5, 0), [0, 0, 200, 255]);
    assert.equal(picture.heights[(0 + 16) * 33 + 5 + 16], -20, 'below zero too');
    assert.deepEqual(at(6, 0), [0, 0, 0, 0]);
});

test('with world memory off the section says so, and asks the bot nothing', () => {
    const said = [];
    const { loadMap } = pageFunctions(pageText('panels_map.js'), ['loadMap'], {
        window: { lastStates: { Andy: { answers: { tool_pause: null } } } }, mapMessage: (_n, text) => said.push(text), mapAsked: {},
        socket: { emit() { throw new Error('asked'); } }, agentEl: () => null });
    loadMap('Andy');
    assert.match(said[0], /World memory is off/);
});

test('a spot of the world is found on the canvas, and a layer added to the map is drawn between the trail and the places', () => {
    const html = pageText('panels_map.js');
    const mapSpots = new Function(`${html.match(/^const mapSpots = .*;$/m)[0]} return mapSpots;`)();
    assert.deepEqual(mapSpots({ x: -16, z: -16, size: 32 }, 640)(0, -8), [320, 160]);
    const drawn = [];
    const pen = new Proxy({ measureText: () => ({ width: 1 }) }, { get: (of, name) => of[name] ?? ((...args) => { drawn.push([name, ...args]); }), set: () => true });
    const canvas = { getContext: () => pen };
    const picture = { x: -16, z: -16, size: 32, trail: [[0, 0, 4, 0]], places: [{ name: 'home', x: 1, z: 1 }], bot: { x: 0, z: 0, yaw: 0 }, blocks: [], heights: [], names: [] };
    const { drawMap } = pageFunctions(html, ['drawMap'], { mapSpots, mapPictures: { Andy: picture }, mapPixels: () => [], ImageData: class {}, window: {}, document: { createElement: () => canvas },
        agentEl: (_n, part) => (part === 'mapCanvas' ? canvas : { clientWidth: 340 }), MAP_LAYERS: [(own, { n, at, dpr }) => own.route(n, at(0, 0), dpr), () => { throw new Error('a bad layer'); }], console: { warn() {} } });
    drawMap('Andy');
    const order = drawn.map(([name]) => name);
    assert.deepEqual(drawn.find(([name]) => name === 'route'), ['route', 'Andy', [170, 170], 1]);
    assert.ok(order.indexOf('route') > order.indexOf('lineTo') && order.indexOf('route') < order.indexOf('fillText'));
});

test('a picture that was lost with the connection is asked for again, and the one there is stays', () => {
    const answers = [], said = [], scope = { window: {}, mapAsked: {}, mapPictures: {}, ASK_MS: 1, mapMessage: (_n, text) => said.push(text), mapNote: () => '', readPicture: picture => picture, drawMap() {}, agentEl: () => null,
        socket: { timeout: () => ({ emit: (...args) => answers.push(args.at(-1)) }) } };
    const { loadMap } = pageFunctions(pageText('panels_map.js'), ['loadMap'], scope);
    loadMap('Andy');
    loadMap('Andy');
    assert.equal(answers.length, 1, 'one at a time');
    answers[0](null, { result: { seen: 1 } });
    loadMap('Andy');
    answers[1](new Error('timed out'));
    assert.deepEqual([said, scope.mapPictures.Andy], [[], { seen: 1 }]);
    loadMap('Andy');
    assert.equal(answers.length, 3);
});
