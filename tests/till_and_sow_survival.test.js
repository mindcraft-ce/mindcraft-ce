// In survival tillAndSow clicks the ground with a hoe and then with the seed. The server turns the ground to
// farmland a moment after the first click, and a seed clicked onto grass before then plants nothing. So the
// seed waits for the farmland, and the skill says it planted only once the crop shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { tillAndSow } from '../src/agent/library/skills.js';

// A field of one block of grass at (1, 63, 2), on a server that answers each click after `lag` ms.
function survivalBot({ lag = 200, seedTakes = true } = {}) {
    const world = new Map([['1,63,2', 'grass_block']]);
    const key = p => `${p.x},${p.y},${p.z}`;
    const items = [{ name: 'iron_hoe' }, { name: 'wheat_seeds' }];
    let held = null;
    const bot = {
        output: '', interrupt_code: false, modes: { isOn: () => false },
        game: { gameMode: 'survival' },
        entity: { position: new Vec3(1.5, 64, 3.5) },
        inventory: { items: () => items, slots: items },
        equip: item => { held = item.name; return Promise.resolve(); },
        blockAt: p => ({ name: world.get(key(p)) ?? (p.y < 63 ? 'dirt' : 'air'), position: new Vec3(p.x, p.y, p.z), boundingBox: 'block' }),
        lookAt: async () => {},
        activateBlock: block => {
            // What the click does is decided by the ground as the server has it when the click arrives.
            const at = key(block.position), ground = world.get(at), hand = held;
            if (hand.endsWith('_hoe') && ground === 'grass_block') setTimeout(() => world.set(at, 'farmland'), lag);
            if (hand === 'wheat_seeds' && ground === 'farmland' && seedTakes)
                setTimeout(() => world.set(key(block.position.offset(0, 1, 0)), 'wheat'), lag);
            return Promise.resolve();
        },
    };
    return { bot, world };
}

test('the seed waits for the farmland, and the crop is there when it says so', async () => {
    const { bot, world } = survivalBot();
    assert.equal(await tillAndSow(bot, 1, 63, 2, 'wheat_seeds'), true);
    assert.equal(world.get('1,63,2'), 'farmland');
    assert.equal(world.get('1,64,2'), 'wheat');
});

test('a seed that does not take is a failure, said so', async () => {
    const { bot } = survivalBot({ seedTakes: false });
    assert.equal(await tillAndSow(bot, 1, 63, 2, 'wheat_seeds'), false);
    assert.match(bot.output, /Could not plant wheat_seeds/);
});
