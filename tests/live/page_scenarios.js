// Live checks of what the MindServer page does with a bot that plays: the MindServer, an agent's own process and a real
// server, with recorded replies (no model calls, free to run). The script is the page: it asks over the same socket.
//   node tests/live/page_scenarios.js [--port=55952] [--mind-port=8087]
// It needs a Minecraft server jar: set MC_TEST_SERVER_JAR, and MC_TEST_JAVA when Java isn't where the stage looks.
//
// The bot stands on the flat world's grass and is asked for three things, each a call of its model's that waits for the page:
//   1. a torch where it stands, which is run
//   2. a walk, which is given another end
//   3. another torch, which is skipped while a zombie comes: the call waits, and the bot fights all the same
// What it did is then read back as the page shows it: the live log, the map from its memory, a changed limit, and the
// same from a terminal.
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';
import { openStage, waitFor, GROUND_Y } from './stage.js';
import { startAgent } from '../helpers/whole_agent.js';
import { tempDir } from '../helpers/temp_dir.js';
import { checkSetup } from '../../src/mindcraft/setup_check.js';
import { runCommand } from '../../src/mindcraft/terminal.js';

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1];
const NAME = 'CEPage';
const G = GROUND_Y;
const MIND_PORT = Number(arg('mind-port') || 8087);

const results = [];
/** One scene. Each builds on the one before, so the first that fails ends the run. */
const scenario = async (name, fn) => {
    const started = Date.now();
    const result = { name, status: 'passed' };
    try { Object.assign(result, await fn()); } catch (error) { Object.assign(result, { status: 'failed', error: error.message }); throw error; }
    finally { result.durationMs = Date.now() - started; results.push(result); console.log(JSON.stringify(result)); }
};

const call = (name, args = {}) => ({ id: `${name}-${Math.random().toString(16).slice(2)}`, name, arguments: args });
const RECORDED = [
    { role: 'task', text: 'A torch first.', calls: [call('placeHere', { type: 'torch' })] },
    { role: 'task', calls: [call('goToCoordinates', { x: 2.5, y: G, z: 0.5, closeness: 0.5 })] },
    { role: 'task', calls: [call('placeHere', { type: 'torch' })] },
    { role: 'task', text: 'All done.' },
];

const stage = await openStage({ port: Number(arg('port') || 55952) });
const dir = tempDir('page-live-');
let agent, page, failed = false;
try {
    const cmd = stage.cmd;
    await cmd(`setworldspawn 0 ${G} 0`);
    await stage.freezeDay();
    await cmd('time set midnight');
    await stage.noSpawning();
    await stage.clearEntities();

    const write = (name, replies) => { const file = path.join(dir, name); writeFileSync(file, JSON.stringify(replies)); return { api: 'replay', model: file }; };
    const profile = {
        name: NAME, model: write('replies.json', RECORDED), embedding: false, cooldown: 0, use_function_calling: true, use_brain_agent: false, tool_narration: 'none',
        modes: { torch_placing: false, item_collecting: false, hunting: false, elbow_room: false, idle_staring: false, self_defense: true, cowardice: false },
    };
    rmSync(`bots/${NAME}`, { recursive: true, force: true }); // this script's own bot: nothing kept from its last run
    const settings = { ...stage.settings, fair_play: 'strict', mindserver_port: MIND_PORT, init_message: '', num_examples: 0, max_messages: 200, load_memory: false,
        world_memory: true, live_log: true, pause_before_tools: true };

    await scenario('the setup check finds the game server, and says when there is none', async () => {
        assert.deepEqual(await checkSetup({ ...settings, profile }), []);
        const [problem] = await checkSetup({ ...settings, port: settings.port + 1, profile });
        assert.equal(problem?.id, 'game');
    });

    agent = await startAgent({ profile, dir, settings });
    await cmd(`tp ${NAME} 0.5 ${G} 0.5 -90 0`);
    await cmd(`give ${NAME} torch 5`);
    await cmd(`give ${NAME} iron_sword 1`);
    const token = process.env.MINDCRAFT_CONTROL_TOKEN;
    page = io(`http://127.0.0.1:${MIND_PORT}`, { reconnection: false, auth: token ? { controlToken: token } : {} });
    const ask = (event, ...args) => page.timeout(20000).emitWithAck(event, ...args);
    const lines = new Map();
    page.on('bot-log', (_name, line) => lines.set(line.id, line));
    const log = () => [...lines.values()];
    const pause = () => agent.state?.answers?.tool_pause;
    const held = async name => { await waitFor(() => pause()?.waiting[0]?.name === name, 30000, () => `${name} is not waiting: ${JSON.stringify(pause())} ${JSON.stringify(log().slice(-4))}`); return pause().waiting[0]; };
    const answer = async args => { const { error, result } = await ask('ask-bot', NAME, 'tool_pause', args); assert.equal(error, undefined); return result; };
    const torches = () => agent.state?.inventory.counts.torch ?? 0;
    const at = () => agent.state.gameplay.position;
    await waitFor(() => torches() === 5 && pause()?.on, 15000, () => JSON.stringify(agent.state));

    await scenario('a call waits for the page, and is made once it is run', async () => {
        agent.tell('Steve', 'light this place');
        const { id, arguments: args } = await held('placeHere');
        assert.deepEqual(args, { type: 'torch' });
        assert.equal(torches(), 5);
        await answer({ id, do: 'run' });
        await waitFor(() => torches() === 4, 15000, () => `torches: ${torches()}`);
    });

    await scenario('a call is made with what it was changed to', async () => {
        const { id } = await held('goToCoordinates');
        await answer({ id, do: 'run', arguments: { x: 8.5, y: G, z: 0.5, closeness: 0.5 } });
        await waitFor(() => at().x > 7.4, 20000, () => JSON.stringify(at()));
    });

    await scenario('while a call waits the bot still fights, and a skipped one is not made', async () => {
        const { id } = await held('placeHere');
        await cmd(`tp ${NAME} 8.5 ${G} 0.5 -90 0`);
        await cmd('difficulty easy'); // a peaceful world has no zombies
        await stage.summon('zombie', 12.5, G, 0.5);
        // A busy bot hits what comes in reach and says nothing of it, so it is the server that is asked.
        const fought = Date.now();
        while (await stage.isThere('zombie')) assert.ok(Date.now() - fought < 30000, 'the zombie still stands');
        assert.equal(pause().waiting[0]?.id, id, 'the call waits on');
        await answer({ id, do: 'skip' });
        await waitFor(() => agent.heard.includes('All done.'), 20000, () => JSON.stringify(agent.heard));
        assert.equal(torches(), 4);
    });

    await scenario('the log has each call with what came of it', async () => {
        const { lines: so_far } = await ask('get-bot-log', NAME);
        const tools = so_far.filter(line => line.type === 'tool');
        assert.deepEqual(tools.map(line => [line.name, line.status]), [['placeHere', 'ok'], ['goToCoordinates', 'ok'], ['placeHere', 'blocked']]);
        assert.equal(tools[1].args.x, 8.5, 'what was really carried out');
        assert.ok(so_far.some(line => line.type === 'heard' && line.from === 'Steve'));
    });

    await scenario('the map holds what the bot saw: the grass, the torch, the way it walked, and itself', async () => {
        // wide enough for the torch wherever the fight ended: the bot follows a zombie ten blocks and more
        const { result, error } = await ask('ask-bot', NAME, 'memory_map', { radius: 32 });
        assert.equal(error, undefined);
        assert.ok(result.names.includes('grass_block') && result.names.includes('torch'), result.names.join());
        assert.ok(result.seen > 40, `${result.seen} columns`);
        assert.ok(result.trail.length > 0);
        // the state is up to a second behind the bot, which may still be coming to rest after the fight
        await waitFor(() => Math.abs(result.bot.x - at().x) < 3, 5000, () => `${result.bot.x} on the map, ${at().x} in the state`);
        return { seen: result.seen, trail: result.trail.length, names: result.names };
    });

    await scenario('a changed limit holds at once and is kept, and a terminal tells the same', async () => {
        const { settings: held } = await ask('get-settings', NAME);
        assert.deepEqual(await ask('set-agent-settings', NAME, { ...held, usage_budget: { usd_per_day: 7 } }, { restart: false }), { success: true });
        await waitFor(() => agent.state.answers.usage_limits.usd_per_day === 7, 5000, () => JSON.stringify(agent.state.answers));
        assert.equal((await ask('get-settings', NAME)).settings.usage_budget.usd_per_day, 7);
        const rows = [], options = { url: `http://127.0.0.1:${MIND_PORT}`, token, print: text => rows.push(text) };
        assert.equal(await runCommand('status', options), 0);
        assert.match(rows[0], new RegExp(`^${NAME} `));
        assert.equal(await runCommand('logs', { ...options, bot: NAME }), 0);
        assert.ok(rows.some(row => /goToCoordinates\(x: 8\.5/.test(row)));
    });

    await scenario('a model is tried through the bot\'s own provider code', async () => {
        const model = write('test.json', [{ role: 'task', text: '', calls: [call('holdItem', { item: 'stone_pickaxe' })] }]);
        const { results: tried, error } = await ask('test-models', { ...settings, profile: { ...profile, model } });
        assert.equal(error, undefined);
        assert.deepEqual([tried.length, tried[0].answered, tried[0].tool, tried[0].error], [1, true, true, null]);
    });
} catch (error) {
    failed = true;
    console.error(error);
} finally {
    console.log(JSON.stringify({ status: failed ? 'failed' : 'passed', results }));
    page?.disconnect();
    await agent?.stop();
    await stage.stop();
    process.exit(failed ? 1 : 0);
}
