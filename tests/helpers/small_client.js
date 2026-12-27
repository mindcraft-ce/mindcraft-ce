// A Minecraft client small enough to read: a jar with a few blocks' states, models and textures laid out as Mojang's
// is, for the tests of what the browser view draws with. Import it only when the optional packages are installed
// (tests/helpers/viewer_packages.js).
import { strToU8, zipSync } from 'fflate';
import { createCanvas } from 'canvas';

/** A PNG of one color. */
export function png(width, height, color = '#ff0000') {
    const canvas = createCanvas(width, height);
    const pen = canvas.getContext('2d');
    pen.fillStyle = color;
    pen.fillRect(0, 0, width, height);
    return canvas.toBuffer('image/png');
}

const cube = {
    parent: 'minecraft:block/block',
    elements: [{ from: [0, 0, 0], to: [16, 16, 16], faces: Object.fromEntries(['down', 'up', 'north', 'south', 'west', 'east'].map(side => [side, { texture: '#all', cullface: side }])) }],
};

/** The jar's files, by path under assets/minecraft/. */
export const SMALL_CLIENT = {
    'blockstates/air.json': { variants: { '': { model: 'minecraft:block/air' } } },
    'blockstates/stone.json': { variants: { '': [{ model: 'minecraft:block/stone' }, { model: 'minecraft:block/stone', y: 180 }] } },
    'blockstates/glass.json': { variants: { '': { model: 'minecraft:block/glass' } } },
    'blockstates/lamp.json': { variants: { 'lit=true': { model: 'minecraft:block/lamp' }, 'lit=false': { model: 'minecraft:block/stone' } } },
    'blockstates/chest.json': { variants: { '': { model: 'minecraft:block/chest' } } },
    'blockstates/ender_chest.json': { variants: { '': { model: 'minecraft:block/chest' } } },
    'blockstates/red_shulker_box.json': { variants: { '': { model: 'minecraft:block/chest' } } },
    'models/block/air.json': {},
    'models/block/block.json': {},
    'models/block/cube_all.json': cube,
    'models/block/stone.json': { parent: 'minecraft:block/cube_all', textures: { all: 'minecraft:block/stone' } },
    // How the newest versions name a texture that may be see-through.
    'models/block/glass.json': { parent: 'minecraft:block/cube_all', textures: { all: { sprite: 'minecraft:block/glass', force_translucent: true } } },
    'models/block/lamp.json': { parent: 'minecraft:block/cube_all', textures: { all: 'minecraft:block/lamp' } },
    // A chest's model has a texture for its chips and no shape: the game draws the chest itself.
    'models/block/chest.json': { textures: { particle: 'minecraft:block/stone' } },
    'textures/block/stone.png': png(16, 16, '#808080'),
    'textures/block/glass.png': png(16, 16, '#ffffff'),
    'textures/block/lamp.png': png(32, 96, '#ffff00'), // three frames of 32 by 32
    'textures/entity/chest/normal.png': png(64, 64, '#aa7722'),
    'textures/entity/chest/normal_left.png': png(64, 64, '#bb7722'),
    'textures/entity/chest/normal_right.png': png(64, 64, '#cc7722'),
    'textures/entity/chest/ender.png': png(64, 64, '#224444'),
    'textures/entity/shulker/shulker_red.png': png(64, 64, '#dd0000'),
    'textures/item/apple.png': png(16, 16, '#00ff00'),
};

/** The jar itself. */
export function smallClientJar(files = SMALL_CLIENT) {
    return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([name, content]) =>
        [`assets/minecraft/${name}`, Buffer.isBuffer(content) ? new Uint8Array(content) : strToU8(JSON.stringify(content))]))));
}
