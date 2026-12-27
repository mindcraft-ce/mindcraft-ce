// An agent with every module of the list that its settings turn on (src/agent/modules.js), on a stand-in bot standing
// in a small world: for a test of the modules together. The modules keep their files under the working folder, so a
// test that uses this moves to a temp folder first (`process.chdir(tempDir(...))`).
import { EventEmitter } from 'node:events';
import settings from '../../settings.js';
import { ActionManager } from '../../src/agent/action_manager.js';
import { MemoryBank } from '../../src/agent/memory_bank.js';
import { getCommands } from '../../src/agent/commands/index.js';
import { initModes } from '../../src/agent/modes.js';
import { MODULES, startModules } from '../../src/agent/modules.js';
import { startTickPhase } from '../../src/utils/tick.js';
import { fixtureWorld, stubBot } from './fixture_world.js';

/**
 * @param {object} [options]
 * @param {object} [options.config] - laid over settings.js, as the object the modules are handed: change it in place
 * @param {object} [options.profile]
 * @param {object[]} [options.modules] - the list to run
 * @param {boolean} [options.inWorld] - whether the bot has spawned
 * @returns {object} the agent, with its `kernel` and `config`
 */
export function wholeModuleAgent({ config = {}, profile = {}, modules = MODULES, inWorld = true } = {}) {
    const world = fixtureWorld({ min: [-16, -4, -16], max: [16, 16, 16] });
    world.fill('stone', [-16, 0, -16], [16, 0, 16]);
    const bot = stubBot(world);
    const noop = async () => {};
    Object.assign(bot, {
        _client: new EventEmitter(), health: 20, food: 20, oxygenLevel: 20, output: '', players: {}, controlState: {},
        inventory: { items: () => [], slots: [] }, chat() {}, dig: noop, clearControlStates() {}, setControlState() {},
        pathfinder: null, setMaxListeners: bot.setMaxListeners,
    });
    startTickPhase(bot, 'early'); // as initBot does: the tick reflexes run on it
    startTickPhase(bot, 'late');
    const agent = {
        name: 'Bot', bot, blocked_actions: [], memory_bank: new MemoryBank(), config: { ...settings, world_id: 'home', ...config },
        prompter: { profile: { name: 'Bot', ...profile }, getInitModes: () => agent.prompter.profile.modes },
        isIdle: () => true, clearBotLogs() {}, requestInterrupt() {}, openChat() {}, exit(code) { throw new Error(`exit ${code}`); },
    };
    agent.actions = new ActionManager(agent);
    initModes(agent);
    if (!inWorld) bot.entity = null;
    agent.kernel = startModules(agent, modules, { config: agent.config });
    return agent;
}

/**
 * Everything the modules did to an agent, as text: what the kernel holds, the commands and the modes. The same settings
 * always give the same text.
 */
export function moduleListing(agent) {
    const commands = getCommands(agent).map(command => command.name).sort();
    const modes = Object.entries(agent.bot.modes.getJson()).map(([name, on]) => `${name}:${on}`);
    return [agent.kernel.describe(), '# Commands', ...commands, '# Modes', ...modes].join('\n');
}
