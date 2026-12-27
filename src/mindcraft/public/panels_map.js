// The Map section of an agent's card: what the bot remembers of the ground round it, seen from above, with the ways it
// walked, the places it knows and the bot itself (src/agent/memory/from_above.js). It holds only what the bot has
// seen: the rest stays dark. The picture is asked for while the section is open and at no other time.
/* global esc, pretty, agentEl, socket, currentAgents, minimized, isPanelOpen */

const MAP_EVERY_MS = 3000;
const ASK_MS = 15000; // longer than the MindServer waits for the bot: after that, or as soon as the connection is lost, no answer comes
const mapPictures = Object.create(null); // name -> the last picture, taken apart (readPicture)
const mapAsked = Object.create(null);    // name -> whether an answer is still to come

/**
 * What else is drawn on every map, over the ground and the ways the bot walked and under its places and the bot itself:
 * add a function here. Each is called with `(pen, { n, picture, at, dpr })` as a map is drawn: the canvas's pen, the
 * agent's name, its picture (readPicture), `at(x, z)` for a spot of the world as canvas pixels, and how many canvas
 * pixels one of the page's is, for the width of a line. The pen's settings are put back after it.
 */
const MAP_LAYERS = [];

/** Turns a spot of the world into pixels of a canvas `side` pixels wide that a picture fills: `at(x, z)` answers [x, y]. */
const mapSpots = ({ x: x0, z: z0, size }, side) => (x, z) => [(x - x0) * side / size, (z - z0) * side / size];

const mapBox = (n) => `<div class="map-frame" data-part="mapFrame" hidden><canvas data-part="mapCanvas" onmousemove='pointAtMap(${esc(JSON.stringify(n))}, event)' onmouseleave='pointAtMap(${esc(JSON.stringify(n))}, null)'></canvas></div>
    <div class="map-note" data-part="mapNote">loading…</div>
    <div class="map-bar" data-part="mapBar" hidden>
        <label>Reach <select data-part="mapReach" onchange='loadMap(${esc(JSON.stringify(n))})'><option value="32">32 blocks</option><option value="48" selected>48 blocks</option><option value="80">80 blocks</option></select></label>
        <label title="Leaves out what is above the bot, to look into the cave or the house it is in"><span class="switch"><input type="checkbox" data-part="mapCut" onchange='loadMap(${esc(JSON.stringify(n))})'><span></span></span>Below its head only</label>
    </div>`;

// What a block looks like from above, by its name: the first that fits. Names not here are a plain gray.
const BLOCK_COLORS = [
    [/^(water|bubble_column|kelp|seagrass|tall_seagrass)/, '#3f66d8'], [/lava|magma/, '#e8641b'], [/^(ice|packed_ice|blue_ice|frosted_ice)/, '#9db8f2'],
    [/snow/, '#eef3f7'], [/stone_brick/, '#85858a'], [/red_sand|terracotta|brick|^crimson|nether_wart|netherrack|nether_brick/, '#9c5238'], [/sand|end_stone|birch_planks/, '#dccf9a'],
    [/cherry_leaves|pink|peony/, '#e7a8c4'], [/spruce_leaves/, '#3f5f3d'], [/leaves|vine|azalea|bush|lily_pad|cactus|bamboo|melon/, '#3d7a28'],
    [/grass|fern|moss_block|moss_carpet|clover|flower|dandelion|poppy|tulip|daisy|bluet|cornflower|orchid|allium|lilac/, '#6fa444'], [/wheat|carrots|potatoes|beetroots|hay|pumpkin/, '#c9ab3c'],
    [/farmland|dirt|podzol|mud|mycelium|path|soul/, '#8a6242'], [/clay/, '#9fa5b3'], [/gravel|tuff|cobble/, '#837f7c'], [/deepslate|blackstone|basalt|bedrock/, '#4b4b50'],
    [/iron_ore/, '#c9a58a'], [/gold/, '#e8c840'], [/copper/, '#c07452'], [/redstone/, '#a8281c'], [/diamond|prismarine|warped/, '#4fb5ad'], [/lapis/, '#2c52b0'], [/emerald/, '#2fae58'], [/coal/, '#3a3a3a'],
    [/stone|andesite|ore$|cobweb/, '#8d8d8d'], [/diorite|quartz|calcite|white|glass|wool/, '#dcdcd8'], [/granite/, '#9a6c59'], [/obsidian|purp|chorus/, '#5b3f78'],
    [/torch|lantern|glowstone|campfire/, '#ffd257'], [/log|wood|stem|planks|fence|door|sign|chest|barrel|crafting|ladder|stairs|slab|bed$|lectern|bookshelf|loom/, '#9b7649'],
];
const colorCache = Object.create(null);
/** A block's color as [red, green, blue]. */
function blockColor(name) {
    return colorCache[name] ??= (BLOCK_COLORS.find(([fits]) => fits.test(name))?.[1] ?? '#77797c').slice(1).match(/../g).map(part => parseInt(part, 16));
}

/** A picture as it was sent, with its columns as arrays: the number of a block's name and its height, by column. */
function readPicture(picture) {
    const bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
    const raw = bytes(picture.heights);
    return { ...picture, blocks: bytes(picture.blocks), heights: Int16Array.from({ length: raw.length / 2 }, (_, i) => (raw[2 * i] | raw[2 * i + 1] << 8) << 16 >> 16) };
}

/** The picture's columns as pixels, red, green, blue and alpha each, shaded as the game's own maps are: a step up from the column north of it is lighter, a step down darker. */
function mapPixels({ size, blocks, heights, names }) {
    const pixels = new Uint8ClampedArray(4 * size * size);
    for (let i = 0; i < blocks.length; i++) {
        if (!blocks[i]) continue; // never seen
        const north = i >= size && blocks[i - size] ? heights[i - size] : heights[i];
        const light = heights[i] > north ? 1.12 : heights[i] < north ? 0.82 : 1;
        const [r, g, b] = blockColor(names[blocks[i] - 1]);
        pixels.set([r * light, g * light, b * light, 255], 4 * i);
    }
    return pixels;
}

function drawMap(n) {
    const canvas = agentEl(n, 'mapCanvas'), frame = agentEl(n, 'mapFrame'), picture = mapPictures[n];
    if (!canvas || !picture) return;
    frame.hidden = false;
    const { size } = picture;
    const width = frame.clientWidth;
    if (!width) return; // the card is folded: drawn when it is open again
    const dpr = window.devicePixelRatio || 1, side = Math.round(width * dpr);
    canvas.width = canvas.height = side;
    const pen = canvas.getContext('2d');
    const small = document.createElement('canvas');
    small.width = small.height = size;
    small.getContext('2d').putImageData(new ImageData(mapPixels(picture), size, size), 0, 0);
    pen.imageSmoothingEnabled = false;
    pen.drawImage(small, 0, 0, side, side);
    const at = mapSpots(picture, side);
    // the ways it walked
    pen.lineCap = 'round';
    for (const [style, wide] of [['rgba(0,0,0,0.35)', 3.5], ['rgba(255,255,255,0.85)', 1.5]]) {
        pen.strokeStyle = style; pen.lineWidth = wide * dpr;
        pen.beginPath();
        for (const [x1, z1, x2, z2] of picture.trail) { pen.moveTo(...at(x1, z1)); pen.lineTo(...at(x2, z2)); }
        pen.stroke();
    }
    for (const layer of MAP_LAYERS) {
        pen.save();
        try { layer(pen, { n, picture, at, dpr }); } catch (error) { console.warn('A layer of the map failed:', error); }
        pen.restore();
    }
    // the places it knows: a ring for one it was only told of
    pen.font = `${11 * dpr}px system-ui, sans-serif`;
    pen.textBaseline = 'middle';
    for (const place of picture.places) {
        const [x, y] = at(place.x, place.z);
        pen.beginPath(); pen.arc(x, y, 4 * dpr, 0, 2 * Math.PI);
        pen.lineWidth = 2 * dpr; pen.strokeStyle = '#141517';
        if (!place.told) { pen.fillStyle = '#e0a54f'; pen.fill(); }
        pen.stroke();
        if (place.told) { pen.lineWidth = dpr; pen.strokeStyle = '#e0a54f'; pen.stroke(); }
        if (!place.name) continue;
        const wide = pen.measureText(place.name).width, right = x + 8 * dpr + wide < side;
        pen.textAlign = right ? 'left' : 'right';
        pen.lineWidth = 3 * dpr; pen.strokeStyle = 'rgba(0,0,0,0.75)'; pen.fillStyle = '#fff';
        pen.strokeText(place.name, x + (right ? 8 : -8) * dpr, y); pen.fillText(place.name, x + (right ? 8 : -8) * dpr, y);
    }
    // the bot, pointing where it looks: yaw 0 is north, and grows to the west
    pen.save();
    pen.translate(...at(picture.bot.x, picture.bot.z));
    pen.rotate(-picture.bot.yaw);
    pen.beginPath(); pen.moveTo(0, -8 * dpr); pen.lineTo(5.5 * dpr, 6 * dpr); pen.lineTo(0, 3 * dpr); pen.lineTo(-5.5 * dpr, 6 * dpr); pen.closePath();
    pen.fillStyle = '#e05a4f'; pen.strokeStyle = '#fff'; pen.lineWidth = 1.5 * dpr; pen.fill(); pen.stroke();
    pen.restore();
}

/** Under the picture: the block under the pointer, or what the picture is. */
function pointAtMap(n, event) {
    const note = agentEl(n, 'mapNote'), picture = mapPictures[n];
    if (!note || !picture) return;
    note.textContent = mapNote(picture);
    if (!event) return;
    const box = event.currentTarget.getBoundingClientRect();
    const dx = Math.floor((event.clientX - box.left) / box.width * picture.size), dz = Math.floor((event.clientY - box.top) / box.height * picture.size);
    const i = dz * picture.size + dx, name = picture.names[picture.blocks[i] - 1];
    note.textContent = name ? `${pretty(name)} at ${picture.x + dx}, ${picture.heights[i]}, ${picture.z + dz}` : `${picture.x + dx}, ${picture.z + dz}: never seen`;
}
const mapNote = (picture) => picture.seen ? 'North is up. What the bot has not seen is dark.' : 'The bot remembers nothing here yet.';

function mapMessage(n, text) {
    const note = agentEl(n, 'mapNote'), frame = agentEl(n, 'mapFrame'), bar = agentEl(n, 'mapBar');
    if (note) note.textContent = text;
    if (frame) frame.hidden = true;
    if (bar) bar.hidden = true;
}

function loadMap(n) {
    const answers = window.lastStates?.[n]?.answers;
    if (answers && !('memory_map' in answers)) return mapMessage(n, 'World memory is off, so there is no map: turn on world_memory in this bot\'s settings.');
    if (mapAsked[n]) return;
    mapAsked[n] = true;
    const asked = { radius: Number(agentEl(n, 'mapReach')?.value) || 48, cut: !!agentEl(n, 'mapCut')?.checked };
    socket.timeout(ASK_MS).emit('ask-bot', n, 'memory_map', asked, (lost, res) => {
        mapAsked[n] = false;
        if (lost) return; // the picture there is stays until the next is asked for
        if (!res?.result) return mapMessage(n, res?.error || 'No map.');
        const first = !mapPictures[n];
        mapPictures[n] = readPicture(res.result);
        const bar = agentEl(n, 'mapBar'), note = agentEl(n, 'mapNote');
        if (bar) bar.hidden = false;
        if (note && (first || !agentEl(n, 'mapCanvas')?.matches(':hover'))) note.textContent = mapNote(res.result);
        drawMap(n);
    });
}

/** Called by startPanels: asks again for each map that can be seen, while it can. */
function startMaps() {
    setInterval(() => {
        if (document.hidden) return;
        for (const { name, in_game } of currentAgents) if (in_game && isPanelOpen(name, 'map') && !minimized[name]) loadMap(name);
    }, MAP_EVERY_MS);
    window.addEventListener('resize', () => { for (const { name } of currentAgents) if (isPanelOpen(name, 'map')) drawMap(name); });
}
