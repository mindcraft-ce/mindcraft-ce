// Live checks of settings changed while the bot plays (src/agent/live_settings.js): the MindServer, an agent's own
// process and a real server, with the settings changed as the page changes them. No model is asked anything.
//   node tests/live/live_settings_scenarios.js [--port=55958] [--mind-port=8086]
// It needs a Minecraft server jar: set MC_TEST_SERVER_JAR, and MC_TEST_JAVA when Java isn't where the stage looks.
//
//   1. A handful of settings at once, prompts and a model among them: taken up, and the bot never leaves the world.
//   2. A feature switched off in the middle of a dig: the dig goes on to its end, and only then is the feature gone.
//   3. Fair play off and on again: a block sealed in stone is known, then not known; the bot walks in between, and
//      what it remembers by name is still there.
//   4. The page of what the bot sees (`render_bot_view`), up and down again.
//   5. A change with a mistake in it: turned down with the reason, and nothing of it is taken up.
//   6. The bot follows a player, endlessly: a change does not wait for that, and it follows on.
//   7. A change that needs a restart, put off, then made: the bot joins the world a second time, and only then.
import { once } from 'node:events';
import { rmSync } from 'node:fs';
import { connect } from 'node:net';
import assert from 'node:assert/strict';
import { openStage, delay, waitFor, GROUND_Y } from './stage.js';
import { tempDir } from '../helpers/temp_dir.js';
import { startAgent, joinWitness } from '../helpers/whole_agent.js';

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1];
const NAME = 'CELiveSet';
const G = GROUND_Y;
const DEBRIS = { x: -4, y: G, z: 0 };

const results = [];
/** One scene. They build on each other, so the first that fails ends the run. */
const scenario = async (name, fn) => {
    const started = Date.now();
    try {
        const details = await fn();
        results.push({ name, status: 'passed', durationMs: Date.now() - started, ...details });
        console.log(JSON.stringify(results.at(-1)));
    } catch (error) {
        results.push({ name, status: 'failed', durationMs: Date.now() - started, error: error.message });
        console.log(JSON.stringify(results.at(-1)));
        throw error;
    }
};

const stage = await openStage({ port: Number(arg('port') || 55958) });
const dir = tempDir('live-settings-');
let agent, witness, failed = false;
try {
    const { cmd } = stage;
    witness = await joinWitness(stage);
    await witness.waitUnder(14, 14);
    await stage.keepLoaded(-16, -16, 16, 16);
    await cmd(`fill -12 ${G} -12 12 ${G + 7} 12 air`);
    await cmd(`fill -12 ${G - 1} -12 12 ${G - 1} 12 stone`);
    await cmd(`setblock ${DEBRIS.x} ${DEBRIS.y} ${DEBRIS.z} ancient_debris`);
    // Sealed in stone, where only a bot that sees through walls knows of it.
    await cmd(`fill 4 ${G} 4 6 ${G + 2} 6 stone`);
    await cmd(`setblock 5 ${G + 1} 5 emerald_block`);
    await cmd(`setworldspawn 0 ${G} 0`);
    stage.fillsFit();
    await stage.noSpawning();
    await stage.clearEntities();

    rmSync(`bots/${NAME}`, { recursive: true, force: true }); // this script's own bot: nothing kept from its last run
    const fair = { fair_play_custom: {}, fair_play: 'strict' };
    agent = await startAgent({ dir, profile: { name: NAME, model: { api: 'replay' }, embedding: false }, settings: {
        ...stage.settings, ...fair, mindserver_port: Number(arg('mind-port') || 8086), world_memory: true, live_log: true, init_message: '', num_examples: 0, load_memory: false,
    } });
    await cmd(`tp ${NAME} 0.5 ${G} 0.5 90 0`);
    await cmd(`give ${NAME} diamond_pickaxe`);
    await stage.letGo();
    await waitFor(() => agent.state, 10000, 'the agent never told its state');

    /** Changes settings as the page does: all of them sent back, with these in them. Answers what the page is told. */
    const change = async (changes, profile = {}, options = {}) => {
        const { settings, entered } = await agent.ask('get-settings');
        return agent.ask('set-agent-settings', { ...settings, ...entered, ...changes, profile: { ...settings.profile, ...profile } }, options);
    };
    const taken = async (...args) => assert.deepEqual(await change(...args), { success: true });
    const run = async (name, params = {}) => { const { result, error } = await agent.ask('run-command', { name, params }); assert.equal(error, null, `${name}: ${error}`); return String(result); };
    const commands = async () => (await agent.ask('get-commands')).commands.map(command => command.name);
    const spawns = () => agent.log.split(`${NAME} spawned.`).length - 1;
    const at = () => agent.state.gameplay.position;
    const walkTo = async (x, z) => {
        const said = await run('goToCoordinates', { x, y: G, z, closeness: 1 });
        await waitFor(() => Math.hypot(at().x - x, at().z - z) < 2.5, 5000, () => `asked to go to ${x}, ${z}, it is at ${JSON.stringify(at())}: ${said}`);
    };
    const stillHere = () => {
        assert.equal(spawns(), 1, 'the agent joined the world once');
        assert.equal(agent.log.includes('Agent process exited'), false, 'its process never ended');
    };

    await scenario('settings, a prompt and a model are taken up as it plays', async () => {
        assert.ok((await commands()).includes('searchForBlock'));
        const started = Date.now();
        // What the page's commands report is said in the game's chat too. This script runs enough of them that a server
        // would throw the bot out for it, so the chat goes off first.
        await taken({ chat_ingame: false, max_messages: 40, blocked_actions: ['!searchForBlock'], narrate_behavior: false, usage_budget: { usd_per_day: 3 }, brain_check_in_seconds: 20 },
            { conversing: 'You are $NAME.', code_model: { api: 'replay' } });
        const tookMs = Date.now() - started;
        assert.equal((await commands()).includes('searchForBlock'), false);
        await taken({ blocked_actions: [] });
        await walkTo(-1, 0.5);
        stillHere();
        return { tookMs };
    });

    await scenario('a feature is switched off between two actions, not in the middle of one', async () => {
        await cmd(`tp ${NAME} ${DEBRIS.x + 2.5} ${G} ${DEBRIS.z + 0.5} 90 45`);
        await delay(1000);
        let dug = null;
        const digging = run('collectBlocks', { type: 'ancient_debris', num: 1 }).then(said => { dug = said; });
        await waitFor(() => agent.state.inventory.equipment.mainHand === 'diamond_pickaxe', 15000, 'the dig never began');
        await delay(1500);
        assert.equal(dug, null, 'the dig is under way');
        await taken({ world_memory: false });
        await digging;
        assert.match(dug, /Broke 1\/1 ancient_debris/, 'the dig came to its end');
        assert.equal((await commands()).includes('recall'), false);
        await taken({ world_memory: true });
        assert.ok((await commands()).includes('recall'));
        stillHere();
    });

    await scenario('fair play goes off and on, and the bot knows and remembers by it', async () => {
        await run('rememberHere', { name: 'the yard' });
        await walkTo(2, 2);
        const around = () => run('nearbyBlocks');
        assert.doesNotMatch(await around(), /emerald_block/, 'sealed in stone, it is unknown');
        await taken({ fair_play: 'off' });
        assert.match(await around(), /emerald_block/, 'with fair play off the bot knows every block');
        await walkTo(-6, 6);
        await taken(fair);
        assert.doesNotMatch(await around(), /emerald_block/, 'and again only what it sees');
        await walkTo(2, 2);
        assert.doesNotMatch(await around(), /emerald_block/);
        assert.match(await run('savedPlaces'), /the yard/);
        stillHere();
    });

    await scenario('the page of what the bot sees goes up and down with its setting', async () => {
        const port = agent.status().viewerPort;
        const answers = () => fetch(`http://127.0.0.1:${port}/`).then(response => response.ok, () => false);
        // Some systems open the page beside a program that holds the port on 127.0.0.1 alone, and that one is who answers there.
        const socket = connect(port, '127.0.0.1');
        const held = await Promise.race([once(socket, 'connect').then(() => true, () => false), delay(2000).then(() => false)]);
        socket.destroy();
        if (held) return { view: 'its port was taken' };
        await taken({ render_bot_view: true });
        // Its port is the same for every agent that is the first of its MindServer, so another run on this computer may have it.
        const taken_by_another = () => /EADDRINUSE/.test(agent.status().viewer_error ?? '');
        await waitFor(() => agent.status().viewer_available === true || taken_by_another(), 120000, () => JSON.stringify(agent.status()));
        if (taken_by_another()) return { view: 'its port was taken' };
        assert.equal(await answers(), true);
        await taken({ render_bot_view: false });
        await delay(1000);
        assert.equal(await answers(), false, 'its port is free again');
        stillHere();
        return { view: 'up and down' };
    });

    await scenario('a change with a mistake in it is turned down whole', async () => {
        const res = await change({ world_memory: false, fair_play: 'custom', fair_play_custom: { fly: true } });
        assert.equal(res.success, false);
        assert.match(res.error, /Unknown fair_play_custom rule: fly/);
        assert.ok((await commands()).includes('recall'));
        assert.equal((await agent.ask('get-settings')).settings.world_memory, true, 'nor is it kept');
        await walkTo(0, 0);
        stillHere();
    });

    await scenario('a change does not wait for an endless follow, which goes on after it', async () => {
        await stage.cmd(`tp ${witness.name} 8.5 ${G} 0.5`);
        await delay(1500);
        let ended = null;
        void agent.ask('run-command', { name: 'followPlayer', params: { player_name: witness.name, follow_dist: 2, seconds: -1 } }).then(({ result, error }) => { ended = error ?? result; }, () => {});
        await waitFor(() => Math.hypot(at().x - 8.5, at().z - 0.5) < 4, 20000, () => `it is at ${JSON.stringify(at())}, and the follow says ${ended}`);
        const started = Date.now();
        await taken({ live_log: false });
        const tookMs = Date.now() - started;
        assert.ok(tookMs < 5000, `the change took ${tookMs} ms`);
        // Taken up again a second after, by itself. The player goes on ahead of the bot, where its screen shows them: one
        // gone behind its back would be lost to it with or without a change.
        await waitFor(() => /followPlayer/.test(agent.state.action.current), 5000, () => `it does ${JSON.stringify(agent.state.action)}`);
        await stage.cmd(`tp ${witness.name} 11.5 ${G} 0.5`);
        await waitFor(() => at().x > 8.7, 15000, () => `the follow did not go on: it is at ${JSON.stringify(at())}`);
        await run('stop');
        stillHere();
        return { tookMs };
    });

    await scenario('what needs a restart waits for it when it is put off', async () => {
        await taken({ world_id: 'another', max_messages: 20 }, {}, { restart: false });
        await delay(500);
        stillHere();
        assert.deepEqual(agent.status().restart_for, ['world_id']);
        assert.deepEqual(await agent.ask('restart-agent'), { success: true });
        await waitFor(() => spawns() === 2, 60000, () => agent.log.slice(-2000));
        await waitFor(() => agent.status().restart_for.length === 0, 10000, 'the restart did not bring the setting in');
    });
    assert.doesNotMatch(agent.log, /Error in the agent update loop|Undoing something failed|MaxListenersExceeded/);
} catch (error) {
    failed = true;
    console.error(error);
} finally {
    console.log(JSON.stringify({ status: failed ? 'failed' : 'passed', results }));
    witness?.quit();
    await agent?.stop();
    await stage.stop();
    process.exit(failed ? 1 : 0);
}
