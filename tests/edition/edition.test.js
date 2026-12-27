// The edition seam (src/agent/edition/): how block states are numbered, how a chunk section lists its
// blocks, which sound packets a server sends, and what a double chest, a sign or a shelf holds, asked for by
// name. Sight, the block search and world memory's look-around stand on these answers, so a wrong one shows up
// as a bot that sees through walls, finds nothing at all, or remembers the wrong thing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import minecraftData from 'minecraft-data';
import registryFactory from 'prismarine-registry';
import chunkFactory from 'prismarine-chunk';
import { editionOf, registerEdition } from '../../src/agent/edition/index.js';
import { javaEdition } from '../../src/agent/edition/java.js';
import { lazyStateTable, scanSection } from '../../src/agent/perception/block_scan.js';

const GAME_VERSION = '1.21.11';

test('Java game data gets the Java answers, and so does game data built by hand', () => {
    assert.equal(editionOf(minecraftData(GAME_VERSION)), javaEdition);
    assert.equal(editionOf(registryFactory(GAME_VERSION)), javaEdition);
    assert.equal(editionOf({ blocksArray: [] }), javaEdition);
});

test('game data of an edition nobody registered is refused, not read as Java', () => {
    assert.throws(() => editionOf({ version: { type: 'unheard_of' } }), /"unheard_of" edition/);
    const answers = { name: 'test' };
    registerEdition('test_only', answers);
    assert.equal(editionOf({ version: { type: 'test_only' } }), answers);
});

test('a state table starts empty, keeps an entry per block state, and reads unknown numbers as 0', () => {
    const registry = minecraftData(GAME_VERSION);
    const table = javaEdition.stateTable(registry);
    const slab = registry.blocksByName.oak_slab;
    assert.equal(table.get(slab.defaultState), 0);
    table.setBlock(slab, 1);
    for (const stateId of javaEdition.stateIdsOf(slab)) assert.equal(table.get(stateId), 1);
    assert.equal(table.get(slab.minStateId - 1), 0, 'the block before is untouched');
    assert.equal(table.get(slab.maxStateId + 1), 0, 'the block after is untouched');
    table.set(registry.blocksByName.stone.defaultState, 7);
    assert.equal(table.get(registry.blocksByName.stone.defaultState), 7);
    // Numbers no state has: past the end, negative, missing.
    table.set(-5, 1);
    for (const stateId of [-5, 1e9, undefined, null]) assert.equal(table.get(stateId), 0, String(stateId));
});

test('state ids of a block come in the order game data lists per-state facts', () => {
    const registry = minecraftData(GAME_VERSION);
    const stairs = registry.blocksByName.oak_stairs;
    const ids = javaEdition.stateIdsOf(stairs);
    assert.equal(ids.length, stairs.maxStateId - stairs.minStateId + 1);
    assert.equal(ids[0], stairs.minStateId);
    assert.equal(ids.at(-1), stairs.maxStateId);
    // Sight pairs each id with the collision shape at the same place in this list.
    assert.equal(registry.blockCollisionShapes.blocks.oak_stairs.length, ids.length);
});

test('a lazy table asks once per state, and never keeps an answer for a number no state has', () => {
    const registry = minecraftData(GAME_VERSION);
    const asked = [];
    const isStone = lazyStateTable(registry, stateId => { asked.push(stateId); return registry.blocksByStateId[stateId]?.name === 'stone'; });
    const stone = registry.blocksByName.stone.defaultState, dirt = registry.blocksByName.dirt.defaultState;
    assert.equal(isStone(stone), true);
    assert.equal(isStone(stone), true);
    assert.equal(isStone(dirt), false);
    assert.equal(isStone(dirt), false);
    assert.deepEqual(asked, [stone, dirt]);
    assert.equal(isStone(-1), false);
});

test('a real chunk section is summarised and skipped when it holds nothing wanted', () => {
    const registry = registryFactory(GAME_VERSION);
    const Chunk = chunkFactory(registry);
    const column = new Chunk({ minY: -64, worldHeight: 384 });
    const stone = registry.blocksByName.stone.defaultState, ore = registry.blocksByName.diamond_ore.defaultState;
    for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) column.setBlockStateId(new Vec3(x, 64, z), stone);
    column.setBlockStateId(new Vec3(3, 65, 4), ore);

    assert.equal(javaEdition.readStateId(column, { x: 3, y: 65, z: 4 }), ore);
    assert.equal(javaEdition.readStateId(column, { x: 3, y: 66, z: 4 }), registry.blocksByName.air.defaultState);

    const summary = javaEdition.sectionSummary(column, 4, -64); // the section from y 64 to 79
    assert.equal(summary.empty, false);
    assert.ok(summary.states.includes(stone) && summary.states.includes(ore));

    const visit = (wanted) => {
        const found = [];
        scanSection(javaEdition, column, 0, 4, 0, -64, wanted, (x, y, z) => found.push([x, y, z]));
        return found;
    };
    assert.deepEqual(visit(id => id === ore), [[3, 65, 4]]);
    // Gold isn't in the palette, so the section's 4096 cells are never read.
    const gold = registry.blocksByName.gold_ore.defaultState;
    let reads = 0;
    const counting = { sections: column.sections, getBlockStateId: pos => { reads++; return column.getBlockStateId(pos); } };
    scanSection(javaEdition, counting, 0, 4, 0, -64, id => id === gold, () => {});
    assert.equal(reads, 0);
});

test('sounds are heard by name and place, from all three Java sound packets, until told to stop', () => {
    const registry = minecraftData(GAME_VERSION);
    const bot = new EventEmitter();
    bot._client = new EventEmitter();
    bot.registry = registry;
    bot.entities = { 7: { position: { x: 1, y: 2, z: 3 } } };
    const heard = [];
    const stop = javaEdition.onSound(bot, (name, position) => heard.push([name, position]));
    const moo = registry.soundsByName['entity.cow.ambient'];
    const protocolId = moo.id - (registry.soundsArray[0].id); // the protocol counts the list from 0
    bot._client.emit('sound_effect', { sound: { soundId: protocolId }, x: 80, y: 16, z: -8 });
    bot._client.emit('named_sound_effect', { soundName: 'minecraft:entity.zombie.ambient', x: 8, y: 8, z: 8 });
    bot._client.emit('entity_sound_effect', { soundId: protocolId, entityId: 7 });
    assert.deepEqual(heard, [
        ['entity.cow.ambient', { x: 10, y: 2, z: -1 }],
        ['minecraft:entity.zombie.ambient', { x: 1, y: 1, z: 1 }],
        ['entity.cow.ambient', { x: 1, y: 2, z: 3 }],
    ]);
    stop();
    assert.deepEqual(['sound_effect', 'named_sound_effect', 'entity_sound_effect', 'explosion'].map(p => bot._client.listenerCount(p)), [0, 0, 0, 0]);
});

test("an explosion is heard where it went off, from the sound inside the explosion packet", () => {
    const registry = minecraftData(GAME_VERSION);
    const bot = new EventEmitter();
    bot._client = new EventEmitter();
    bot.registry = registry;
    const heard = [];
    javaEdition.onSound(bot, (name, position) => heard.push([name, position]));
    const boom = registry.soundsByName['entity.generic.explode'];
    bot._client.emit('explosion', { center: { x: 4.5, y: 70, z: -2.5 }, radius: 3, sound: { soundId: boom.id - registry.soundsArray[0].id } });
    // An older server's explosion packet carries no sound: it sends one in a sound packet of its own.
    bot._client.emit('explosion', { x: 4.5, y: 70, z: -2.5, radius: 3 });
    // And one that says not to play it makes none.
    bot._client.emit('explosion', { center: { x: 9, y: 70, z: 9 }, radius: 3, sound: { soundId: boom.id - registry.soundsArray[0].id }, playSound: false });
    assert.deepEqual(heard, [['entity.generic.explode', { x: 4.5, y: 70, z: -2.5 }]]);
});

test("an explosion is heard on the versions whose packet gives the blast's middle as x, y, z (Java 1.21.2 to 1.21.8)", () => {
    for (const version of ['1.21.3', '1.21.4', '1.21.6', '1.21.8']) {
        const registry = minecraftData(version);
        // The packet's shape is read off the game data, so that a change to it there fails here.
        const fields = registry.protocol.play.toClient.types.packet_explosion[1].map(field => field.name);
        assert.deepEqual(fields.filter(name => ['x', 'y', 'z', 'center', 'sound'].includes(name)), ['x', 'y', 'z', 'sound'], version);
        const bot = new EventEmitter();
        bot._client = new EventEmitter();
        bot.registry = registry;
        const heard = [];
        javaEdition.onSound(bot, (name, position) => heard.push([name, position]));
        const boom = registry.soundsByName['entity.generic.explode'];
        bot._client.emit('explosion', { x: 4.5, y: 70, z: -2.5, sound: { soundId: boom.id - registry.soundsArray[0].id } });
        assert.deepEqual(heard, [['entity.generic.explode', { x: 4.5, y: 70, z: -2.5 }]], version);
    }
});

test('a state is found from a block name and the properties given, the rest left at their defaults', () => {
    const registry = minecraftData(GAME_VERSION);
    const wheat = registry.blocksByName.wheat;
    assert.equal(javaEdition.stateOfProps(registry, 'wheat', null), wheat.defaultState);
    assert.equal(javaEdition.stateOfProps(registry, 'wheat', { age: 7 }), wheat.maxStateId, 'ripe wheat is its last state');
    assert.equal(javaEdition.stateOfProps(registry, 'wheat', { age: '3' }), wheat.minStateId + 3, 'a value may come as a string');
    assert.equal(javaEdition.stateOfProps(registry, 'wheat', { colour: 'red', age: 99 }), wheat.defaultState,
        'a property it lacks, or a value it cannot take, changes nothing');
    assert.equal(javaEdition.stateOfProps(registry, 'stone', { age: 7 }), registry.blocksByName.stone.defaultState);
    assert.equal(javaEdition.stateOfProps(registry, 'no_such_block', {}), null);
});

test('a state is read back into its named properties, each value a string, as stateOfProps builds it', () => {
    const registry = minecraftData(GAME_VERSION);
    const door = javaEdition.stateOfProps(registry, 'oak_door', { facing: 'east', half: 'upper', open: true, hinge: 'right' });
    assert.deepEqual(javaEdition.propsOfState(registry, door), { facing: 'east', half: 'upper', hinge: 'right', open: 'true', powered: 'false' });
    assert.deepEqual(javaEdition.propsOfState(registry, registry.blocksByName.wheat.maxStateId), { age: '7' });
    assert.equal(javaEdition.propsOfState(registry, registry.blocksByName.stone.defaultState), null, 'a block with no properties');
    for (const name of ['chest', 'oak_stairs', 'red_bed', 'redstone_wire']) {
        const block = registry.blocksByName[name];
        for (let state = block.minStateId; state <= block.maxStateId; state++)
            assert.equal(javaEdition.stateOfProps(registry, name, javaEdition.propsOfState(registry, state)), state, `${name} state ${state} round trip`);
    }
});

test('Java keeps a double chest\'s pairing in the state, so there is nothing more to say about the other half', () => {
    assert.equal(javaEdition.otherHalfOf({ position: { x: 0, y: 64, z: 0 }, entity: { pairx: 1 } }), null);
});

test('a Java block state is drawn as itself: its name and every property', () => {
    const registry = minecraftData(GAME_VERSION);
    const stairs = javaEdition.stateOfProps(registry, 'oak_stairs', { facing: 'west', half: 'top', shape: 'inner_left' });
    assert.deepEqual(javaEdition.drawnState(registry, stairs),
        { name: 'oak_stairs', props: { facing: 'west', half: 'top', shape: 'inner_left', waterlogged: 'false' } });
    assert.deepEqual(javaEdition.drawnState(registry, registry.blocksByName.stone.defaultState), { name: 'stone', props: {} });
    assert.equal(javaEdition.drawnState(registry, 1e9), null, 'a number no state has');
});

test('a block state of a Java version that numbers states by block and data value is drawn with its properties too', () => {
    const registry = registryFactory('1.12.2');
    const drawn = (name, data) => javaEdition.drawnState(registry, (registry.blocksByName[name].id << 4) | data);
    assert.deepEqual(drawn('log', 4), { name: 'log', props: { axis: 'x' } });
    assert.equal(drawn('water', 5).props.level, '5');
    // Those versions don't send how a stair turns its corner: the client works it out.
    assert.deepEqual(drawn('oak_stairs', 7).props, { facing: 'north', half: 'top', shape: 'straight' });
    assert.deepEqual(drawn('stone', 0), { name: 'stone', props: {} });
});

test('Java\'s signs read their own text, which the seam passes on side by side', () => {
    assert.deepEqual(javaEdition.signSidesOf({ getSignText: () => ['Wheat\nfarm', ''] }), ['Wheat\nfarm', '']);
    assert.deepEqual(javaEdition.signSidesOf({ name: 'stone' }), [], 'a block with no text');
    assert.deepEqual(javaEdition.signSidesOf(null), [], 'nothing there');
});

test('a Java shelf shows its three slots, read from the block entity the server sends every player', () => {
    // As mineflayer keeps it: the probe of a live shelf gave exactly this shape.
    const shelf = (props, blockEntity) => ({ name: 'oak_shelf', getProperties: () => props, blockEntity });
    const seen = javaEdition.shelfOf(shelf({ facing: 'south', powered: false },
        { align_items_to_bottom: 0, Items: [{ count: 7, Slot: 0, id: 'minecraft:iron_ingot' }, { count: 4, Slot: 2, id: 'minecraft:string' }] }));
    assert.deepEqual(seen, { facing: 'south', powered: false, slots: [{ name: 'iron_ingot', count: 7 }, null, { name: 'string', count: 4 }] });
    assert.deepEqual(javaEdition.shelfOf(shelf({ facing: 'east', powered: true }, { align_items_to_bottom: 0 })),
        { facing: 'east', powered: true, slots: [null, null, null] }, 'an empty shelf, powered');
    assert.equal(javaEdition.shelfOf(shelf({ facing: 'north', powered: false }, undefined)).slots, null, 'items not known: a remembered block');
    assert.equal(javaEdition.shelfOf({ name: 'chest' }), null);
    assert.equal(javaEdition.shelfOf({ name: 'shelf_mushroom' }), null, 'a mushroom on a tree is no shelf');
    assert.equal(javaEdition.shelfOf(null), null);
});
