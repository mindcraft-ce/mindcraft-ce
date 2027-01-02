// Which ways there is room for a bed. It takes two cells in a row: the foot goes where the bed is placed, and the head in
// the cell beyond it, the way the player looks as they place it.

const WAYS = [['south', 0, 1], ['north', 0, -1], ['east', 1, 0], ['west', -1, 0]];
// What the head can take the place of: the game's own list of blocks that give way to another (its tag `replaceable`),
// less lava and fire.
const GIVES_WAY = new Set(['air', 'cave_air', 'void_air', 'water', 'bubble_column', 'snow', 'grass', 'short_grass', 'tall_grass',
    'short_dry_grass', 'tall_dry_grass', 'fern', 'large_fern', 'dead_bush', 'bush', 'leaf_litter', 'vine', 'glow_lichen', 'resin_clump',
    'seagrass', 'tall_seagrass', 'crimson_roots', 'warped_roots', 'nether_sprouts', 'hanging_roots']);
const closed = block => block?.boundingBox === 'block';

/**
 * How a bed would lie with its foot in a cell, for each of the four ways.
 * @param {Vec3} foot
 * @param {(cell: Vec3) => object|null} blockAt - the block in a cell, null where the bot can't tell
 * @returns {{facing: string, head: Vec3, inTheWay: string|null, seen: boolean, sleeps: boolean, stands: boolean}[]}
 *   `inTheWay`: what keeps the head out of its cell, null for nothing the bot knows of; `seen`: whether it knows that cell;
 *   `sleeps`: no block right over either half, under which nobody can sleep; `stands`: there is a block under the head
 */
export function waysToLie(foot, blockAt) {
    return WAYS.map(([facing, dx, dz]) => {
        const head = foot.offset(dx, 0, dz), block = blockAt(head);
        return {
            facing, head, inTheWay: block && !GIVES_WAY.has(block.name) ? block.name : null, seen: Boolean(block),
            sleeps: ![foot, head].some(half => closed(blockAt(half.offset(0, 1, 0)))),
            stands: closed(blockAt(head.offset(0, -1, 0))),
        };
    });
}

/**
 * The best of the ways with nothing in the way of the head: one the bot has seen, that can be slept in, with ground under
 * the head, and then the one that points away from the bot the most. Undefined when there is none.
 * @param {ReturnType<waysToLie>} ways
 * @param {Vec3} foot
 * @param {Vec3} from - where the bot stands
 */
export function bestWay(ways, foot, from) {
    const ahead = ({ head }) => (head.x - foot.x) * (foot.x + 0.5 - from.x) + (head.z - foot.z) * (foot.z + 0.5 - from.z);
    return ways.filter(way => !way.inTheWay)
        .sort((a, b) => b.seen - a.seen || b.sleeps - a.sleeps || b.stands - a.stands || ahead(b) - ahead(a))[0];
}
