// The browser view (`render_bot_view`) on a real server (no model calls, free to run).
//   node tests/live/browser_view_scenarios.js [--port=55964] [--hold]
//
// The unit tests build their own chunks. This checks what the page is told of a world a server sent: the right block
// at each spot, something drawn for each, and what changes, moves and is left behind followed. The page is stood in for
// by tests/helpers/view_page.js, so no browser is needed. `--hold` leaves the server, the bot and the view up when the
// steps are done, to look at the scene in a browser until Ctrl-C.
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { supportedVersions } from 'prismarine-viewer/viewer/lib/version.js';
import rootSettings from '../../settings.js';
import { setSettings } from '../../src/agent/settings.js';
import { openView } from '../../src/agent/browser_view/index.js';
import { openPage } from '../helpers/view_page.js';
import { openStage, delay, waitFor, GROUND_Y } from './stage.js';

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1];
const NAME = 'Viewed';
const results = [];
/** One step. They build on each other, so the first that fails ends the run. */
const step = async (name, fn) => {
    const started = Date.now();
    const result = { name, status: 'passed', ...await fn(), durationMs: Date.now() - started };
    results.push(result);
    console.log(JSON.stringify(result));
};
const stage = await openStage({ port: Number(arg('port') || 55964) });
const cmd = stage.cmd;
const at = (dx, dy, dz) => new Vec3(dx, GROUND_Y + dy, dz);
const xyz = position => `${position.x} ${position.y} ${position.z}`;
let bot, view, page;

// What stands in front of the bot: where, and the block.
const SCENE = [
    [at(5, 0, -3), 'stone'],
    [at(5, 0, -2), 'oak_stairs'],
    [at(5, 0, -1), 'glass'],
    [at(5, 0, 0), 'oak_fence'],
    [at(5, 0, 1), 'crafting_table'],
    [at(5, 0, 2), 'chest'],
    [at(5, 0, 3), 'oak_leaves'],
    [at(5, 1, -3), 'torch'],
    [at(4, -1, 2), 'water'],
];

try {
    setSettings({ ...rootSettings, ...stage.settings });
    const mcdata = await import('../../src/utils/mcdata.js');
    bot = mcdata.initBot(NAME);
    bot.on('error', error => console.error('Bot error:', error.message));
    await stage.join(bot);
    await cmd(`tp ${NAME} 0.5 ${GROUND_Y} 0.5 -90 0`);
    await delay(2500); // the chunks round the bot arrive after the teleport
    await stage.freezeDay();
    await stage.noRandomTicks(); // leaves with no log by them would fall away
    await cmd(`fill ${xyz(at(-2, 0, -5))} ${xyz(at(14, 6, 5))} air`);
    for (const [spot, name] of SCENE) await cmd(`setblock ${xyz(spot)} ${name}`);
    await delay(800);

    await step('the view opens, with the block models of the version played', async () => {
        view = await openView(bot, { port: 0, version: bot.version });
        page = await openPage(view.port);
        await waitFor(() => page.columns() >= 60, 20000, () => 'the land round the bot on the page');
        return { version: bot.version, columns: page.columns() };
    });

    await step('the page has each block of the scene where it stands, and draws it', () => {
        const drawn = {};
        for (const [spot, name] of SCENE) {
            assert.equal(page.blockAt(spot)?.name, name, `at ${xyz(spot)}, where the bot has ${bot.blockAt(spot)?.name}`);
            drawn[name] = page.facesAt(spot);
            // prismarine-viewer's own block models, for the versions it has them for, have none for a chest.
            if (name !== 'chest' || !supportedVersions.includes(bot.version)) assert.ok(drawn[name] > 0, `nothing is drawn for ${name}`);
        }
        assert.equal(page.blockAt(at(0, -1, 0)).name, 'grass_block');
        assert.equal(page.facesAt(at(0, 1, 0)), 0, 'air is not drawn');
        return drawn;
    });

    await step('a block whose model is put together from parts is drawn as it stands', async () => {
        const scaffolding = at(7, 0, -4), old = at(7, 0, 0), newer = at(7, 0, 3);
        await cmd(`setblock ${xyz(scaffolding)} scaffolding`);
        await cmd(`setblock ${xyz(old)} cobblestone_wall`);
        await waitFor(() => page.blockAt(old).name === 'cobblestone_wall', 5000, () => 'the wall on the page');
        const faces = { scaffolding: page.facesAt(scaffolding), cobblestone_wall: page.facesAt(old) };
        assert.ok(faces.scaffolding > 0, 'nothing is drawn for scaffolding');
        if (!bot.registry.blocksByName.calcite_wall) return faces; // a game version before it
        await cmd(`setblock ${xyz(newer)} calcite_wall`);
        await waitFor(() => page.blockAt(newer).name === 'calcite_wall', 5000, () => 'the newer wall on the page');
        assert.equal(page.facesAt(newer), faces.cobblestone_wall, 'a wall that stands alone is a post, whatever it is of');
        return { ...faces, calcite_wall: page.facesAt(newer) };
    });

    await step('it looks from where the bot stands and turns with it', async () => {
        assert.ok(Math.hypot(page.at().pos.x - bot.entity.position.x, page.at().pos.z - bot.entity.position.z) < 0.1);
        await bot.look(1, 0.3, true);
        await waitFor(() => Math.abs(page.at().yaw - bot.entity.yaw) < 0.01 && Math.abs(page.at().pitch - 0.3) < 0.05, 5000, () => 'the turn on the page');
        await bot.lookAt(at(5, 1, 0), true);
    });

    await step('a block that is broken or placed changes on the page', async () => {
        const spot = SCENE[0][0];
        await cmd(`setblock ${xyz(spot)} air`);
        await waitFor(() => page.blockAt(spot).name === 'air', 5000, () => 'the stone gone from the page');
        assert.equal(page.facesAt(spot), 0);
        await cmd(`setblock ${xyz(spot)} gold_block`);
        await waitFor(() => page.blockAt(spot).name === 'gold_block', 5000, () => 'the gold on the page');
        assert.ok(page.facesAt(spot) > 0);
    });

    await step('a mob that comes is on the page, and goes from it', async () => {
        const pig = () => [...page.mobs.values()].find(mob => mob.name === 'pig');
        await cmd(`summon pig ${xyz(at(4, 0, -4))}`);
        await waitFor(pig, 5000, () => 'the pig on the page');
        await stage.clearEntities();
        await waitFor(() => !pig(), 5000, () => 'the pig gone from the page');
    });

    await step('land the bot leaves is taken off the page, and new land is put on it', async () => {
        const before = at(0, -1, 0);
        await cmd(`tp ${NAME} 400.5 ${GROUND_Y} 400.5`);
        await waitFor(() => page.blockAt(at(400, -1, 400))?.name === 'grass_block', 20000, () => 'the new land on the page');
        await waitFor(() => page.blockAt(before) === null, 10000, () => 'the old land gone from the page');
        await cmd(`tp ${NAME} 0.5 ${GROUND_Y} 0.5 -90 0`);
        await waitFor(() => page.blockAt(SCENE[1][0])?.name === SCENE[1][1], 20000, () => 'the scene back on the page');
        return { columns: page.columns() };
    });

    await step('in another dimension the page has that one, and nothing of the last', async () => {
        const chest = SCENE.find(([, name]) => name === 'chest')[0], floor = new Vec3(0, 0, 0);
        await cmd(`execute in ${stage.nether} run tp ${NAME} 0.5 70 0.5`);
        await waitFor(() => page.blockAt(floor)?.name === 'bedrock', 20000, () => 'the floor of the Nether on the page');
        assert.notEqual(page.blockAt(chest)?.name, 'chest');
        const { dimension } = bot.game;
        await cmd(`execute in overworld run tp ${NAME} 0.5 ${GROUND_Y} 0.5 -90 0`);
        await waitFor(() => page.blockAt(chest)?.name === 'chest', 20000, () => 'the scene back on the page');
        assert.equal(page.blockAt(floor).name, 'air', 'the floor of the Nether is gone');
        return { dimension };
    });

    console.log(JSON.stringify({ status: 'passed', results }));
    if (process.argv.includes('--hold')) {
        console.log(`The scene is at http://localhost:${view.port} until Ctrl-C`);
        await cmd(`summon pig ${xyz(at(4, 0, -4))}`);
        await new Promise(resolve => process.once('SIGINT', resolve));
    }
} catch (error) {
    console.error(error);
    console.log(JSON.stringify({ status: 'failed', error: error.message, results }));
    process.exitCode = 1;
} finally {
    page?.close();
    await view?.close();
    try { bot?.quit?.(); } catch { /* the connection may be gone already */ }
    await stage.stop();
    process.exit(process.exitCode ?? 0);
}
