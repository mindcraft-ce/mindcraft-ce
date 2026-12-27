// The whole agent, or several, for a live script: the MindServer and each agent's own process, started the way a person
// starts them (`node main.js --profiles <file>`), on the server of a stage (tests/live/stage.js). And a witness: a second player of the script's own, to read the
// world back with.
//
// The script talks to the agent as the MindServer's page does: it sends what a player says, and hears what the
// agent says and the state the MindServer hands out. The agent's process is another program, so the script
// holds no `bot` for it; whatever the scene needs of the agent's player is typed into the server's console.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import Vec3 from 'vec3';
import { io } from 'socket.io-client';
import rootSettings from '../../settings.js';
import { setSettings } from '../../src/agent/settings.js';
import { GROUND_Y } from '../live/stage.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Starts the MindServer and one agent, and waits until the agent is in the world and the MindServer answers.
 * @param {object} options
 * @param {object} options.profile - the agent's profile; its `name` is the player's name
 * @param {object} options.settings - laid over the repo's settings: the stage's, the MindServer's port
 *   (`mindserver_port`) and whatever the scene sets
 * @param {string} options.dir - a folder to write the profile in
 * @param {number} [options.spawnMs] - how long the agent may take to be in the world
 * @returns {Promise<object>} `name`; `log`, all the two processes have printed (the script's own output
 *   carries it too, each line marked `[agent]`); `heard`, what the agent has said, each trimmed; `state`, the
 *   agent's last state from the MindServer (null before the first); `onState(fn)`, called with each state as
 *   it arrives; `running`, whether the MindServer's process is; `tell(from, message)`, which says something to the agent as that player; `ask(event, ...args)`, a
 *   question of the page's about it; `status()`, what the MindServer tells its page of it; `stop()`
 */
export async function startAgent({ profile, ...options }) {
    const [agent] = await startAgents({ profiles: [profile], ...options });
    return agent;
}

/**
 * Starts the MindServer and several agents, each a player and a process of its own, as startAgent starts one.
 * @param {object} options - startAgent's, with `profiles` in place of `profile`
 * @returns {Promise<object[]>} each agent as startAgent gives it, in the order of the profiles, with `leave()`, which
 *   has the MindServer end that agent's process. They share the MindServer, so `log` is the same for all, and
 *   `stop()` on one ends them all.
 */
export async function startAgents({ profiles, settings, dir, spawnMs = 60000 }) {
    const profilePaths = profiles.map(profile => {
        const file = path.join(dir, `profile-${profile.name}.json`);
        writeFileSync(file, JSON.stringify(profile));
        return file;
    });

    let log = '', socket = null, exited = false, status = [];
    const child = spawn(process.execPath, ['main.js', '--profiles', ...profilePaths], {
        env: { ...process.env, SETTINGS_JSON: JSON.stringify(settings) }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    // Kept whole for the script to search, and passed on to the script's own output a line at a time, marked,
    // so a run's log shows what the agent was doing around each step.
    let pending = '';
    const capture = data => {
        log += data;
        const lines = (pending + data).split('\n');
        pending = lines.pop();
        for (const line of lines) process.stderr.write(`[agent] ${line}\n`);
    };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    child.once('exit', () => { exited = true; });
    // The processes go with the script, however it ends.
    const kill = () => { if (!exited) child.kill('SIGTERM'); };
    process.on('exit', kill);

    const watchers = new Map(profiles.map(({ name }) => [name, []]));
    const agents = profiles.map(({ name }) => ({
        name,
        get log() { return log; },
        get running() { return !exited; },
        heard: [],
        state: null,
        onState(fn) { watchers.get(name).push(fn); },
        tell(from, message) { socket.emit('send-message', name, { from, message }); },
        leave() { socket.emit('stop-agent', name); },
        /** Asks the MindServer about this agent as the page does (`ask-bot`, `run-command`, ...), and gives its answer; rejects when none comes in 90 s. */
        ask: (event, ...args) => new Promise((resolve, reject) => socket.timeout(90000)
            .emit(event, name, ...args, (late, answer) => (late ? reject(new Error(`no answer to ${event}`)) : resolve(answer)))),
        /** What the MindServer last told its page of the agent. */
        status: () => status.find(each => each.name === name) ?? null,
        /** Asks the MindServer to shut down, which takes the agent out of the world, and ends the processes. */
        async stop() {
            if (socket) {
                socket.emit('shutdown');
                await delay(2500);
                socket.disconnect();
                socket = null;
            }
            if (!exited) {
                child.kill('SIGTERM');
                await Promise.race([once(child, 'exit'), delay(5000)]);
            }
            process.off('exit', kill);
        },
    }));

    try {
        const started = Date.now();
        for (const { name } of agents) while (!log.includes(`${name} spawned.`)) {
            if (exited) throw new Error(`The agent's process ended before ${name} was in the world: ${log.slice(-2500)}`);
            if (Date.now() - started > spawnMs) throw new Error(`${name} was not in the world within ${spawnMs / 1000} s: ${log.slice(-2500)}`);
            await delay(50);
        }
        socket = io(`http://127.0.0.1:${settings.mindserver_port}`, { reconnection: false, auth: { controlToken: process.env.MINDCRAFT_CONTROL_TOKEN } });
        socket.on('bot-output', (from, message) => { agents.find(agent => agent.name === from)?.heard.push(String(message).trim()); });
        socket.on('agents-status', agents => { status = agents; });
        socket.on('state-update', states => {
            for (const agent of agents) {
                // One the agent didn't answer for in time says only that (`error`): the next comes in a second.
                if (!states?.[agent.name] || states[agent.name].error) continue;
                agent.state = states[agent.name];
                for (const fn of watchers.get(agent.name)) fn(agent.state);
            }
        });
        await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
        socket.emit('listen-to-agents');
    } catch (error) {
        await agents[0].stop();
        throw error;
    }
    return agents;
}

/**
 * Joins a second player of the script's own, to read the world back with, or for the agent to
 * meet: the agent is another program, and a console answers little. It waits in a pit under the ground, shut in by the
 * ground itself, where the agent can neither see nor meet it. Join it before the scene is built: joining sets the world's rules back to
 * what every script starts from.
 * @param {object} stage - from openStage()
 * @param {string} [name]
 * @returns {Promise<object>} `bot`; `waitUnder(x, z)`; `blockAt(x, y, z)`, a block's name; `quit()`
 */
export async function joinWitness(stage, name = 'Witness') {
    setSettings({ ...rootSettings, ...stage.settings });
    const { initBot } = await import('../../src/utils/mcdata.js');
    const bot = initBot(name);
    bot.on('error', error => console.error('Witness error:', error.message));
    await stage.join(bot);
    return {
        bot,
        name,
        /**
         * Digs the pit under the ground's top block at (x, z) and puts the witness in it. The witness stands on
         * that spot first, so the server has the place loaded when the console digs.
         */
        async waitUnder(x, z) {
            await stage.cmd(`tp ${name} ${x + 0.5} ${GROUND_Y} ${z + 0.5}`);
            await delay(2000);
            await stage.cmd(`fill ${x} ${GROUND_Y - 3} ${z} ${x} ${GROUND_Y - 2} ${z} air`);
            await stage.cmd(`tp ${name} ${x + 0.5} ${GROUND_Y - 3} ${z + 0.5}`);
            await delay(1500);
        },
        blockAt: (x, y, z) => bot.blockAt(new Vec3(x, y, z))?.name ?? null,
        quit() { try { bot.quit(); } catch { /* gone already */ } },
    };
}
