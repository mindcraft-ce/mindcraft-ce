// Live fair-play scenarios against a real server (no model calls, free to run).
//   node tests/live/fairplay_scenarios.js [--port=55922] [--mindserver-port=8093]
// Needs a Minecraft Java server jar: set MC_TEST_SERVER_JAR, MC_TEST_VERSION when it isn't 26.1.2, and
// MC_TEST_JAVA when Java isn't where the fixture looks for it. It runs on the stage (stage.js).
//
// The unit tests check each rule on hand-built worlds. These check the whole thing put together the way
// a real agent runs it: fair play installed by its normal hook, CE's real skills and modes, real chunk
// data and packets. The server console is the "director" that builds each scene, so the bot never needs
// a command or operator rights itself.
//
// The throwaway server has anti-xray off, so the bot is sent every buried ore. Passing here means the
// bot-side rules hold with no help from the server.
//
// The last step starts a whole agent with `fair_play: "strict"` in its settings and a recorded model
// reply that asks for two diamond ore, to check the setting itself, from settings to the command.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Vec3 from 'vec3';
import { io } from 'socket.io-client';
import rootSettings from '../../settings.js';
import { setSettings } from '../../src/agent/settings.js';
import { openStage, delay, waitFor } from './stage.js';

const port = Number(process.argv.find(a => a.startsWith('--port='))?.split('=')[1] || 55922);
const mindPort = Number(process.argv.find(a => a.startsWith('--mindserver-port='))?.split('=')[1] || 8093);
const NAME = 'FairPlayer', AGENT = 'FairAgent';
const results = [];
const step = async (name, fn) => {
    const started = Date.now();
    const details = await fn();
    const result = { name, status: 'passed', durationMs: Date.now() - started, ...(details || {}) };
    results.push(result);
    console.log(JSON.stringify(result));
};

const stage = await openStage({ port });
const scratch = mkdtempSync(path.join(tmpdir(), 'fairplay-scenarios-')); // the whole agent's profile and replies
let bot, child, socket, agentLog = '';
try {
    setSettings({ ...rootSettings, ...stage.settings, fair_play: 'strict' });
    const { initBot } = await import('../../src/utils/mcdata.js');
    const { ActionManager } = await import('../../src/agent/action_manager.js');
    const { initModes } = await import('../../src/agent/modes.js');
    const { installFairPlay } = await import('../../src/agent/fairplay/install.js');
    const { SEARCH_HINT_NO_MEMORY: SEARCH_HINT } = await import('../../src/agent/fairplay/commands.js');
    const { getCommand } = await import('../../src/agent/commands/index.js');
    const { readByModel } = await import('../../src/agent/turn/result.js');
    const skills = await import('../../src/agent/library/skills.js');

    bot = initBot(NAME);
    bot.on('error', error => console.error('Bot error:', error.message));
    await stage.join(bot);
    const cmd = stage.cmd;

    // The parts of a CE agent that skills, modes and fair play use, without a model behind them.
    const agent = {
        name: NAME, bot, shut_up: true, last_sender: null, blocked_actions: [],
        prompter: { profile: {}, getInitModes: () => ({}) },
        self_prompter: { isActive: () => false, stopLoop: () => {} },
        openChat: () => {}, handleMessage: () => {},
        clearBotLogs: () => { bot.output = ''; bot.interrupt_code = false; },
        requestInterrupt: () => {
            bot.interrupt_code = true; bot.stopDigging(); bot.pathfinder.setGoal(null); bot.clearControlStates(); bot.pvp?.stop();
        },
        isIdle: () => !agent.actions.executing,
    };
    agent.actions = new ActionManager(agent);
    bot.on('mining_progress', ({ message }) => agent.actions.reportProgress(message));
    initModes(agent);
    // What an action's result reads as to the model: the result, with what the modules add in passing.
    const act = async (label, fn) => readByModel(agent, await agent.actions.runAction(label, fn, { timeout: 1 }));
    const rawName = (x, y, z) => bot.blockAt(new Vec3(x, y, z))?.name; // the test may peek at the truth; the bot may not
    const count = item => bot.inventory.items().filter(i => i.name === item).reduce((n, i) => n + i.count, 0);

    // A stone platform in the air, the bot in the middle facing east, with a pickaxe and some dirt. The land
    // is kept loaded, so the console can rebuild it while no bot is on the server.
    await stage.keepLoaded(-16, -16, 16, 16);
    await cmd('fill -14 69 -14 14 69 14 stone');
    await cmd('fill -14 70 -14 14 82 14 air');
    await cmd(`tp ${NAME} 0.5 70 0.5 -90 0`);
    await cmd(`give ${NAME} iron_pickaxe`);
    await cmd(`give ${NAME} dirt 8`);
    // East: a lump of stone with three diamonds buried inside.
    await cmd('fill 5 70 -2 9 74 2 stone');
    const buried = [[7, 72, 0], [8, 71, -1], [7, 71, 1]];
    for (const [x, y, z] of buried) await cmd(`setblock ${x} ${y} ${z} diamond_ore`);
    // South: a sealed stone room with a chest in it.
    await cmd('fill -2 70 6 2 73 10 stone');
    await cmd('fill -1 70 7 1 72 9 air');
    await cmd('setblock 0 70 8 chest');
    await delay(2500);

    await step('fair play off: the raw bot is sent the buried diamonds, and finds them', () => {
        const diamond = bot.registry.blocksByName.diamond_ore.id;
        assert.equal(bot.findBlocks({ matching: diamond, maxDistance: 16, count: 10 }).length, 3);
        assert.match(getCommand('!nearbyBlocks').perform(agent), /diamond_ore/);
    });

    const handle = installFairPlay(agent);
    assert.ok(handle, 'fair play installed');

    await step('what the model reads about its surroundings leaves out the buried diamonds', () => {
        const nearby = getCommand('!nearbyBlocks').perform(agent);
        assert.match(nearby, /- stone/);
        assert.doesNotMatch(nearby, /diamond/);
    });

    await step('asked for diamonds it has not seen, the bot says so and does not walk toward the buried ones', async () => {
        const start = bot.entity.position.clone();
        const result = await act('test:collect', () => skills.collectBlockResult(bot, 'diamond_ore', 3));
        assert.notEqual(result.status, 'ok', result.text);
        assert.ok(result.text.includes(SEARCH_HINT), result.text);
        assert.ok(bot.entity.position.distanceTo(start) < 1.5, 'it stayed where it was');
        for (const [x, y, z] of buried) assert.equal(rawName(x, y, z), 'diamond_ore');
        return { text: result.text.replace(SEARCH_HINT, '').trim() };
    });

    await step('with one diamond in view it mines that one, and the buried ones stay untouched', async () => {
        await cmd('setblock 5 71 0 diamond_ore'); // on the face of the lump, in plain view
        await delay(800);
        const result = await act('test:collect', () => skills.collectBlockResult(bot, 'diamond_ore', 3));
        assert.equal(result.broken, 1, result.text);
        assert.equal(count('diamond'), 1, result.text);
        for (const [x, y, z] of buried) assert.equal(rawName(x, y, z), 'diamond_ore', `the buried diamond at ${x}, ${y}, ${z} is still there`);
        return { text: result.text.replace(SEARCH_HINT, '').trim() };
    });

    await step('once a tunnel opens the lump, the diamond inside is found and mined', async () => {
        await cmd(`tp ${NAME} 0.5 70 0.5 -90 0`);
        await cmd('fill 5 71 0 6 72 0 air'); // a tunnel two high into the lump, up to the diamond at 7, 72, 0
        await delay(1000);
        const result = await act('test:collect', () => skills.collectBlockResult(bot, 'diamond_ore', 1));
        assert.equal(result.broken, 1, result.text);
        assert.notEqual(rawName(7, 72, 0), 'diamond_ore', 'the one the tunnel opened was mined');
        assert.equal(rawName(8, 71, -1), 'diamond_ore', 'the others are still buried');
        assert.equal(rawName(7, 71, 1), 'diamond_ore');
        return { text: result.text.trim() };
    });

    await step('the chest in the sealed room is not found; once a doorway is opened it is, and the skill works', async () => {
        await cmd(`tp ${NAME} 0.5 70 0.5 0 0`);
        await delay(800);
        const dirt = count('dirt');
        const before = await act('test:chest', () => skills.putInChest(bot, 'dirt', 1));
        assert.match(before.text, /Could not find a chest( or barrel)? nearby/);
        assert.ok(before.text.includes(SEARCH_HINT), before.text);
        assert.equal(count('dirt'), dirt);
        await cmd('fill 0 70 6 0 71 6 air'); // a doorway facing the bot
        await delay(800);
        const after = await act('test:chest', () => skills.putInChest(bot, 'dirt', 1));
        assert.equal(after.status, 'ok', after.text);
        assert.equal(count('dirt'), dirt - 1, after.text);
        return { text: after.text.trim() };
    });

    await step('a zombie behind a wall triggers no mode; once there is a gap to see it through, the bot reacts', async () => {
        await cmd('difficulty easy');
        await cmd('time set midnight');
        await cmd(`tp ${NAME} 0.5 70 -2.5 180 0`);
        await cmd('fill -3 70 -6 3 73 -6 stone'); // a wall to the north
        await stage.summonStill('zombie', 0.5, 70, -8.5);
        await delay(1500);
        assert.equal(Object.values(bot.entities).filter(e => e.name === 'zombie').length, 1, 'the raw bot knows about the zombie');
        const start = bot.entity.position.clone();
        await bot.modes.update();
        await delay(300);
        assert.equal(agent.actions.executing, false, 'no mode fired');
        assert.doesNotMatch(getCommand('!entities').perform(agent), /zombie/);
        await cmd('fill -1 70 -6 1 71 -6 air'); // a gap in the wall
        await delay(800);
        assert.match(getCommand('!entities').perform(agent), /zombie/, 'now it is seen');
        // CE's first mode for a hostile mob in view is "cowardice": back away from it.
        await bot.modes.update();
        await waitFor(() => agent.actions.executing, 3000, () => 'no mode fired once the zombie was in view');
        const mode = agent.actions.currentActionLabel;
        await waitFor(() => !agent.actions.executing, 30000, () => `the mode never finished (${agent.actions.currentActionLabel})`);
        const moved = bot.entity.position.distanceTo(start);
        assert.ok(moved > 3, `the bot moved away (${moved.toFixed(1)} blocks)`);
        await cmd('kill @e[type=zombie]');
        await cmd('difficulty peaceful');
        return { mode };
    });

    await step('a whole agent with fair_play "strict", told to collect two diamond ore, takes only the one in view', async () => {
        bot.quit();
        bot = null;
        await cmd('fill -14 70 -14 14 82 14 air');
        await cmd('fill 5 70 -2 9 74 2 stone');
        await cmd('setblock 7 72 0 diamond_ore');       // inside the lump
        await cmd('setblock -6 70 0 diamond_ore');      // in the open, west
        await cmd('setworldspawn 0 70 0');
        assert.ok(!stage.log.includes('That position is not loaded'), 'the scene was rebuilt');
        // The model's replies, recorded: one call to collect two diamond ore, then plain words.
        const transcript = path.join(scratch, 'replies.json');
        const said = { role: 'task', text: 'That is all the diamond ore I can see.' };
        writeFileSync(transcript, JSON.stringify([
            { role: 'task', calls: [{ id: 'call-1', name: 'collectBlocks', arguments: { type: 'diamond_ore', num: 2 } }] },
            said, said, said, said,
        ]));
        const profilePath = path.join(scratch, 'profile.json');
        writeFileSync(profilePath, JSON.stringify({ name: AGENT, model: { api: 'replay', model: transcript }, embedding: false, use_function_calling: true }));
        // This scene's own bot: nothing kept from its last run, so the memory read below is this run's alone.
        rmSync(`bots/${AGENT}`, { recursive: true, force: true });
        child = spawn(process.execPath, ['main.js', '--profiles', profilePath], { env: { ...process.env, SETTINGS_JSON: JSON.stringify({
            ...stage.settings, mindserver_port: mindPort, init_message: '',
            num_examples: 0, load_memory: false, fair_play: 'strict',
        }) }, stdio: ['pipe', 'pipe', 'pipe'] });
        child.stdout.on('data', data => { agentLog += data; });
        child.stderr.on('data', data => { agentLog += data; });
        await waitFor(() => agentLog.includes(`${AGENT} spawned.`), 60000, () => agentLog.slice(-2500));
        assert.match(agentLog, /\[fair play\] strict mode is on\./);
        await cmd(`tp ${AGENT} 0.5 70 0.5 0 0`);
        await cmd(`give ${AGENT} diamond_pickaxe`);
        let state;
        const messages = [];
        socket = io(`http://127.0.0.1:${mindPort}`, { reconnection: false, auth: { controlToken: process.env.MINDCRAFT_CONTROL_TOKEN } });
        socket.on('state-update', states => { state = states[AGENT]; });
        socket.on('bot-output', (name, message) => { if (name === AGENT) messages.push(message); });
        await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
        socket.emit('listen-to-agents');
        socket.emit('send-message', AGENT, { from: 'ADMIN', message: 'Collect two diamond ore.' });
        await waitFor(() => messages.some(m => m.includes('all the diamond ore I can see')), 90000, () => agentLog.slice(-3000));
        const turns = JSON.parse(readFileSync(`bots/${AGENT}/memory.json`, 'utf8')).turns.map(turn => String(turn.content));
        const outcome = turns.find(text => text.startsWith('collectBlocks:'));
        assert.match(outcome ?? '', /Broke 1\/2 diamond_ore/, turns.join(' | '));
        await waitFor(() => state?.inventory?.counts?.diamond >= 1, 10000, () => JSON.stringify(state?.inventory?.counts));
        // The server says whether the diamond inside the lump is still there.
        assert.ok(await stage.isBlock(7, 72, 0, 'diamond_ore'), 'the diamond inside the lump is still there');
        assert.equal(state.inventory.counts.diamond, 1);
        return { diamonds: state.inventory.counts.diamond, outcome };
    });

    console.log(JSON.stringify({ status: 'passed', steps: results.length }));
} catch (error) {
    console.error(error);
    if (agentLog) console.error(agentLog.slice(-4000));
    console.log(JSON.stringify({ status: 'failed', error: error.message, passedSteps: results.length }));
    process.exitCode = 1;
} finally {
    bot?.quit();
    socket?.emit('shutdown');
    if (socket) await delay(2500);
    socket?.disconnect();
    child?.kill('SIGTERM');
    await stage.stop();
    rmSync(scratch, { recursive: true, force: true });
}
