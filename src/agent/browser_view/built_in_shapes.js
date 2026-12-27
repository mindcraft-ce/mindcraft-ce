// Block models for chests and shulker boxes. The game draws these in its own code, as it does mobs, so its model files
// have no shape for them and they would be missing from the view. They are boxes, with the pictures the game has for
// them.

// The pictures are laid out as a mob's are: the sides of a box in a row, its top and bottom above them. They are 64
// pixels across, where a block model counts any texture as 16.
const PER_PIXEL = 16 / 64;

/**
 * One box as an element of a block model.
 * @param {string} texture
 * @param {number[]} from - its low corner, in sixteenths of a block
 * @param {number[]} size - along x, y and z
 * @param {number[]} at - where its picture starts, in pixels
 * @param {boolean} [upended] - a chest's picture is the wrong way up, sides and all
 */
function box(texture, from, [w, h, d], [u, v], upended = false) {
    const face = (left, top, width, height) => {
        const [right, bottom] = [left + width, top + height];
        return { texture, uv: (upended ? [right, bottom, left, top] : [left, top, right, bottom]).map(pixel => pixel * PER_PIXEL) };
    };
    const top = face(u + d, v, w, d), under = face(u + d + w, v, w, d);
    return {
        from,
        to: [from[0] + w, from[1] + h, from[2] + d],
        faces: {
            west: face(u, v + d, d, h), north: face(u + d, v + d, w, h), east: face(u + d + w, v + d, d, h), south: face(u + 2 * d + w, v + d, w, h),
            up: upended ? under : top, down: upended ? top : under,
        },
    };
}

// A chest faces south as it is modeled, and is turned about the upright axis from there.
const TURNED = { south: 0, west: 90, north: 180, east: 270 };
// How far across the block a chest reaches, by which half of a double one it is, and its lock with it.
const CHESTS = { single: { x: 1, width: 14, lock: [7, 2] }, left: { x: 0, width: 15, lock: [0, 1] }, right: { x: 1, width: 15, lock: [15, 1] } };

function chestModel(texture, { x, width, lock: [lockX, lockWidth] }) {
    return {
        textures: { particle: texture },
        elements: [
            box(texture, [x, 0, 1], [width, 10, 14], [0, 19], true),
            box(texture, [x, 9, 1], [width, 5, 14], [0, 0], true),
            box(texture, [lockX, 7, 15], [lockWidth, 4, 1], [0, 0], true),
        ],
    };
}

const shulkerModel = texture => ({
    textures: { particle: texture },
    elements: [box(texture, [0, 0, 0], [16, 8, 16], [0, 28]), box(texture, [0, 4, 0], [16, 12, 16], [0, 0])],
});
// A shulker box stands up as it is modeled.
const TIPPED = { up: {}, down: { x: 180 }, north: { x: 90 }, south: { x: 90, y: 180 }, west: { x: 90, y: 270 }, east: { x: 90, y: 90 } };

/** The picture of a chest block: `waxed_exposed_copper_chest` has `copper_exposed`, `chest` has `normal`. */
function chestPicture(name) {
    const [, state, kind] = /^(?:waxed_)?(?:(exposed|weathered|oxidized)_)?(?:(\w+)_)?chest$/.exec(name);
    return [kind ?? 'normal', state].filter(Boolean).join('_');
}

/**
 * Gives the chests and shulker boxes of a client their shapes, in place.
 * @param {{blockstates: object, models: object, textures: object}} client - from the client's files, with its pictures
 *   of chests and shulkers among the textures as `chest/normal` and `shulker/shulker_red`
 */
export function addBuiltInShapes({ blockstates, models, textures }) {
    /** A model of that name in each of the ways the block can stand: `ways` is [when, turn] by turn. */
    const stand = (variants, name, model, ways) => {
        models[name] = model;
        for (const [when, turn] of ways) variants[when] = { model: name, ...turn };
    };
    for (const block of Object.keys(blockstates)) {
        const variants = {};
        if (/(^|_)chest$/.test(block)) {
            for (const [type, shape] of Object.entries(CHESTS)) {
                const texture = `chest/${chestPicture(block)}${type === 'single' ? '' : `_${type}`}`;
                if (!textures[texture]) continue; // an ender chest is never double
                stand(variants, `${block} ${type}`, chestModel(texture, shape), Object.entries(TURNED).map(([facing, y]) => [`facing=${facing},type=${type}`, { y }]));
            }
        } else if (/(^|_)shulker_box$/.test(block)) {
            const texture = `shulker/shulker${block === 'shulker_box' ? '' : `_${block.replace(/_shulker_box$/, '')}`}`;
            if (textures[texture]) stand(variants, `${block} closed`, shulkerModel(texture), Object.entries(TIPPED).map(([facing, turn]) => [`facing=${facing}`, turn]));
        }
        if (Object.keys(variants).length) blockstates[block] = { variants };
    }
}
