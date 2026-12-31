// The bots from a terminal: `node main.js status`, `logs <bot>`, `start <bot>` and `stop <bot>` (docs/mindserver-page.md).
//
// It runs no bots. It asks the MindServer that is running, over the same socket and with the same control token as the
// page, and says what it answers. Without a MindServer there is nothing to ask, and it says that.
import { io } from 'socket.io-client';

export const COMMANDS = ['status', 'logs', 'start', 'stop'];
const CONNECT_MS = 5000, ANSWER_MS = 15000;
// With `port: -1` the bot's server is looked for as it starts, on 16,000 ports, before there is an answer.
const START_MS = 60000;
const LAST_PRINTED = 20; // rows of the bot's output that `logs` shows above what it did

const time = at => new Date(at).toLocaleTimeString([], { hour12: false });
const argumentsText = args => Object.entries(args ?? {}).map(([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`).join(', ');

/** One line of a bot's live log as a row of text, and more rows for a text of several. */
export function rowOf(line) {
    const who = { heard: `${line.from ?? 'system'}:`, ran: `${line.from} ran`, said: line.to ? `said to ${line.to}:` : 'said:', thought: `${line.by} thought:`, wake: 'Brain woken:',
        mode: 'by itself:', job: `job ${line.status}:`, stop: 'stopped:', error: 'error:' }[line.type] ?? '';
    const words = line.type === 'tool' ? `${line.name}(${argumentsText(line.args)}) ${line.status}${line.ms >= 100 ? ` in ${(line.ms / 1000).toFixed(1)} s` : ''}${line.text ? `: ${line.text}` : ''}`
        : [who, line.text].filter(Boolean).join(' ');
    return `${time(line.at)}  ${words.replaceAll('\n', '\n          ')}`;
}

async function connect({ url, token, open }) {
    const socket = open(url, { auth: token ? { controlToken: token } : {}, reconnection: false, forceNew: true });
    let agents = null;
    const listed = new Promise(resolve => socket.on('agents-status', list => { agents = list; resolve(); }));
    try {
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('timed out')), CONNECT_MS);
            socket.once('connect', () => { clearTimeout(timer); resolve(); });
            socket.once('connect_error', error => { clearTimeout(timer); reject(error); });
        });
    } catch {
        socket.disconnect();
        throw new Error(`No MindServer answers at ${url}. Is Mindcraft running? Start it with "node main.js".`);
    }
    const ask = async (event, ...args) => {
        const answer = await socket.timeout(event === 'start-agent' ? START_MS : ANSWER_MS).emitWithAck(event, ...args).catch(() => { throw new Error('The MindServer did not answer.'); });
        if (answer?.error) throw new Error(/Unauthorized/.test(answer.error) ? 'The MindServer wants its control token: set MINDCRAFT_CONTROL_TOKEN to the one it was started with.' : answer.error);
        return answer;
    };
    // Without the right token no list comes, so a question that is refused then is asked first.
    return { socket, ask, agents: async () => { await ask('get-bot-messages'); await listed; return agents; } };
}

/**
 * Runs one of the commands.
 * @param {string} command - one of COMMANDS
 * @param {object} options
 * @param {string} options.url - the MindServer's address
 * @param {string|null} [options.token] - its control token
 * @param {string} [options.bot] - the bot's name, for all but `status`
 * @param {boolean} [options.follow] - `logs` goes on as the bot does
 * @param {boolean} [options.output] - `logs` shows what the bot's process printed, in place of what it did
 * @param {(text: string) => void} [options.print]
 * @param {Promise<void>} [options.until] - ends a follow
 * @returns {Promise<number>} the exit code
 */
export async function runCommand(command, { url, token = null, bot = null, follow = false, output = false, print = console.log, open = io, until = new Promise(() => {}) }) {
    let server = null;
    try {
        server = await connect({ url, token, open });
        const agents = await server.agents();
        if (command === 'status') {
            const statuses = await server.ask('get-agent-statuses');
            if (!agents.length) print('No bots.');
            const wide = Math.max(...agents.map(({ name }) => name.length), 0);
            for (const { name, in_game, socket_connected, host, port, minecraft_version } of agents) {
                const doing = statuses.find(status => status.name === name);
                const state = !in_game ? (socket_connected ? 'joining' : 'stopped') : doing?.action ? `${doing.status}: ${doing.action}` : doing?.status ?? 'in the game';
                print(`${name.padEnd(wide)}  ${state}  (${host}:${port}, ${minecraft_version})`);
            }
            return 0;
        }
        const names = agents.map(({ name }) => name);
        const name = names.find(each => each === bot) ?? names.find(each => each.toLowerCase() === String(bot).toLowerCase());
        if (!name) throw new Error(`There is no bot named ${bot}. ${names.length ? `There ${names.length === 1 ? 'is' : 'are'} ${names.join(', ')}.` : 'There are none.'}`);
        // The MindServer starts a bot that is running over again.
        if (command === 'start' && agents.find(agent => agent.name === name).socket_connected) {
            print(`${name} is running already.`);
            return 0;
        }
        if (command === 'start' || command === 'stop') {
            await server.ask(`${command}-agent`, name);
            print(command === 'start' ? `${name} is starting.` : `${name} is stopping.`);
            return 0;
        }
        return await logs(server, name, { follow, output, print, until });
    } catch (error) {
        console.error(error.message);
        return 1;
    } finally { server?.socket.disconnect(); }
}

async function logs({ socket, ask }, name, { follow, output, print, until }) {
    const gone = new Promise(resolve => socket.once('disconnect', resolve)).then(() => { throw new Error('The MindServer has gone.'); });
    gone.catch(() => {}); // told only while following
    const over = Promise.race([until, gone]);
    over.catch(() => {});

    // A tool's line is printed once it has its result.
    const printed = new Set();
    const show = line => {
        if (printed.has(line.id) || line.status === 'running') return;
        printed.add(line.id);
        print(rowOf(line));
    };
    const waiting = []; // lines that come while the ones so far are being fetched
    let live = line => waiting.push(line);
    if (follow && !output) socket.on('bot-log', (from, line) => { if (from === name) live(line); });

    const so_far = await ask('get-bot-log', name);
    if (output) {
        // Followed, a line that is still being written comes once it is whole.
        const text = follow ? so_far.output.slice(0, so_far.output.lastIndexOf('\n') + 1) : so_far.output;
        if (text || !follow) print(text.trimEnd());
    }
    else {
        const last = so_far.output.trimEnd().split('\n').slice(-LAST_PRINTED).join('\n');
        if (last) print(`What its process printed last (all of it: bots/${name}/output.log):\n${last}\n`);
        if (!so_far.on) print('The live log is off for this bot (live_log in its settings).');
        // a call that is still going is said to be, since nothing else will
        for (const line of so_far.lines) if (follow || line.status !== 'running') show(line); else print(rowOf(line));
        live = show;
        waiting.forEach(show);
    }
    if (!follow) return 0;
    if (!output) { await over; return 0; }
    for (let from = so_far.output_size, ended = false; !ended;) {
        ended = await Promise.race([over.then(() => true), new Promise(resolve => setTimeout(resolve, 1000, false))]);
        // Each answer holds only so much of what was printed since.
        for (let more; more?.output !== '';) {
            more = await ask('get-bot-log', name, { since: from });
            if (more.output) print(more.output.trimEnd());
            from = more.output_size;
        }
    }
    return 0;
}
