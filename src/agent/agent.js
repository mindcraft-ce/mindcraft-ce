import { History } from './history.js';
import { Coder } from './coder.js';
import { Prompter } from '../models/prompter.js';
import { initModes } from './modes.js';
import { initBot } from '../utils/mcdata.js';
import { escapeSpawnWater } from '../utils/spawn_safety.js';
import { containsCommand, wordsBeforeCommand, commandExists, executeCommand, truncCommandMessage, isAction, unblockableAmong } from './commands/index.js';
import { carryOutCommand } from './commands/tool_call.js';
import { ActionManager } from './action_manager.js';
import { MemoryBank } from './memory_bank.js';
import { selfPrompterOf } from './self_prompting/points.js';
import convoManager from './conversation.js';
import { handleTranslation, handleEnglishTranslation } from '../utils/translator.js';
import { keepChatPiecesPlain } from '../utils/text.js';
import { addBrowserViewer } from './vision/browser_viewer.js';
import { serverProxy, sendOutputToServer } from './mindserver_proxy.js';
import settings from './settings.js';
import { isFailureReply } from '../models/failure_replies.js';
import { speak } from './speak.js';
import { AgentSystem } from './agents/system.js';
import { ToolStallGuard } from './agents/tool_stall_guard.js';
import { asToolResult, toolResult } from './tool_result.js';
import { stallMessage } from './user_messages.js';
import { DecisionService } from './decisions.js';
import { log, validateNameFormat, handleDisconnection } from './connection_handler.js';
import { SERVER_AWAY } from '../process/exit_codes.js';
import { pushPositionIfMoved } from './topography/service.js';
import { Feed } from './topography/feed.js';
import { LiveSettings } from './live_settings.js';
import { listModules, startModules, endModules, endModulesNow } from './modules.js';
import { readByModel } from './turn/result.js';
import { offerMessage, sayReply, takeTurn } from './turn/message.js';
import { nameAtStart } from '../utils/names.js';

/** The chat command that applies a profile's skin, or null when the profile doesn't set one. */
export function skinCommand(profile) {
    return profile?.skin ? `/skin set URL ${profile.skin.model} ${profile.skin.path}` : null;
}

// Fire-and-forget an async operation whose failure should be logged, not crash the
// process: an un-awaited rejection would otherwise take the agent down on Node's
// default unhandled-rejection behaviour. The operation starts at once, not a microtask
// later: history.save() writes its file before it returns, and cleanKill relies on that.
function fireAndForget(operation, label) {
    const report = error => console.error(`${label}:`, error?.message ?? error);
    try { Promise.resolve(operation()).catch(report); } catch (error) { report(error); }
}

export class Agent {
    legacyStopGeneration = 0;
    // Answers on text commands run side by side, numbered as they begin. A model's !stop ends those that began
    // before its own.
    legacyTurns = 0;
    legacyStoppedBefore = 0;
    // Where Cartography's map feed takes its chunks from (the `source` option in topography/feed.js).
    // Set before start(); null keeps the default, the columns the server has sent the bot.
    feedSource = null;
    // Player messages come in through receiveMessage, one at a time and in order (intake is the chain that
    // keeps that order). Chat said within settings.listen_cooldown of the first message is answered once,
    // for all of it (waiting_answer); a command run by a player or the MindServer page bumps
    // player_message_generation and cancels that answer.
    intake = Promise.resolve();
    waiting_answer = null;
    player_message_timer = null;
    player_message_generation = 0;

    async start(load_mem=false, init_message=null, count_id=0, note=null) {
        this.last_sender = null;
        this.count_id = count_id;
        this.prompting = 0;
        this._disconnectHandled = false;
        this.cancelWaitingAnswer();
        this.intake = Promise.resolve();

        // Initialize components
        this.actions = new ActionManager(this);
        this.liveSettings = new LiveSettings(this); // before the prompter fills the profile in with its defaults
        this.prompter = new Prompter(this, settings.profile);
        this.name = (this.prompter.getName() || '').trim();
        console.log(`Initializing agent ${this.name}...`);
        console.log(`${this.name} action interface: ${this.prompter.use_tools ? 'native tool calling' : 'text !commands'}${this.prompter.use_brain ? ' (Brain/RP/Task agents)' : ''}`);
        
        // Validate Name Format
        // connection_handler now ensures the message has [LoginGuard] prefix
        const nameCheck = validateNameFormat(this.name);
        if (!nameCheck.success) {
            log(this.name, nameCheck.msg);
            process.exit(1);
            return;
        }
        
        this.history = new History(this);
        this.coder = new Coder(this);
        this.memory_bank = new MemoryBank();
        this.decisions = new DecisionService(this, this.prompter.profile.decisions ?? settings.decisions);
        convoManager.initAgent(this);
        if (this.prompter.use_tools) this.agentSystem = new AgentSystem(this);
        await this.prompter.initExamples();

        let save_data = null;
        if (load_mem) {
            save_data = this.history.load();
        }
        this.takeBlockedActions();

        // The modules are read before the bot is made: they are set up in the same tick as it, before its plugins load.
        const modules = await listModules();

        console.log(this.name, 'logging into minecraft...');
        this.bot = initBot(this.name);
        this.bot.on('mining_progress', ({message}) => this.actions.reportProgress(message));
        this.actions.attachSkillProgress(this.bot);
        this.startFeed();
        
        // Bind events
        this.bot.once('kicked', (reason) => this.onDisconnect('Kicked', reason));
        this.bot.once('end', (reason) => this.onDisconnect('Disconnected', reason));
        this.bot.on('error', (err) => {
            if (String(err).includes('Duplicate') || String(err).includes('ECONNREFUSED')) {
                 this.onDisconnect('Error', err);
            } else {
                 this.connection_error = err;
                 log(this.name, `[LoginGuard] Connection Error: ${String(err)}`);
            }
        });

        initModes(this);
        // The agent's modules (src/agent/modules.js), those its settings turn on and those that are always on. One
        // that fails to set up throws, and the agent does not start without it.
        startModules(this, modules);
        this.endModulesOnExit();

        this.bot.on('login', () => {
            console.log(this.name, 'logged in!');
            this.joined = true; // the server takes the bot's client settings from here on (live_settings.js)
            serverProxy.login();
            
            // Set skin for profile, requires Fabric Tailor. (https://modrinth.com/mod/fabrictailor)
            // With no skin configured nothing is sent: "/skin clear" is an unknown command on every
            // server without that mod, and shows up in its log at each login.
            const skin = skinCommand(this.prompter.profile);
            if (skin) this.bot.chat(skin);
        });
		const spawnTimeoutDuration = settings.spawn_timeout;
        const spawnTimeout = setTimeout(() => {
            const msg = `Bot has not spawned after ${spawnTimeoutDuration} seconds. Exiting.`;
            log(this.name, msg);
            // a server that was asked and has let nobody in by now is away
            this.exit(!this.joined && this.bot._client?.socket ? SERVER_AWAY : 1, msg);
        }, spawnTimeoutDuration * 1000);
        // A bot can spawn underwater and be stuck or drowning before it does anything.
        // Recover during spawn only, so intentional underwater movement later is not interrupted.
        let spawnRecovery = Promise.resolve();
        this.bot.on('spawn', () => {
            spawnRecovery = escapeSpawnWater(this.bot).catch(error => {
                console.warn('Spawn water recovery failed:', error?.message || error);
                return { recovered: false, error };
            });
        });
        // Settles once the bot has spawned and is out of the water: what holds everything up waits for it (the camera).
        this.spawnSettled = new Promise(resolve => { this.bot.once('spawn', () => resolve(spawnRecovery)); });
        this.bot.once('spawn', async () => {
            try {
                clearTimeout(spawnTimeout);
                await this.spawnSettled;
                // From here on the session's history is worth saving if the connection drops.
                this.spawned = true;
                addBrowserViewer(this.bot, count_id);

                // wait for a bit so stats are not undefined
                await new Promise((resolve) => setTimeout(resolve, 1000));
                
                console.log(`${this.name} spawned.`);
                this.clearBotLogs();
              
                this._setupEventHandlers(save_data, init_message, note);
                this.startEvents();

            } catch (error) {
                console.error('Error in spawn event:', error);
                this.exit(0, `Error in spawn event: ${error?.message || error}`);
            }
        });
    }

    /** The commands the agent is not to have, as the settings say now. */
    takeBlockedActions() {
        this.blocked_actions = settings.blocked_actions || [];
        // The commands are read through this list from here on (commands/index.js), so it holds for a command a
        // module adds later as well.
        for (const name of unblockableAmong(this.blocked_actions)) console.warn(`Command ${name} is unblockable`);
    }

    /** Feeds the map from now on, by the settings as they are, in place of the feed there was. */
    startFeed() {
        this.feed?.stop();
        // The feed owns the chunk events and the seen ledger (see topography/feed.js).
        this.feed = new Feed(this, { source: this.feedSource });
        this.seen = this.feed.seen;
        try { this.feed.attach(this.bot); } catch (e) { console.warn('[topography] chunk feed:', e?.message || e); }
    }

    async _setupEventHandlers(save_data, init_message, note=null) {
        this.agentSystem?.onSpawn();
        const ignore_messages = [
            "Set own game mode to",
            "Set the time to",
            "Set the difficulty to",
            "Teleported ",
            "Set the weather to",
            "Gamerule "
        ];
        
        const respondFunc = async (username, message) => {
            try {
                if (message === "") return;
                if (username === this.name) return;
                if (settings.only_chat_with.length > 0 && !settings.only_chat_with.includes(username)) return;
                if (ignore_messages.some((m) => message.startsWith(m))) return;

                this.shut_up = false;

                console.log(this.name, 'received message from', username, ':', message);

                if (convoManager.isOtherAgent(username)) {
                    console.warn('received whisper from other bot??')
                }
                else {
                    await this.receiveMessage(username, message);
                }
            } catch (error) {
                console.error('Error handling message:', error);
            }
        }

		this.respondFunc = respondFunc;

        this.bot.on('whisper', respondFunc);
        
        this.bot.on('chat', (username, message, translate) => {
            // output of another player's command, like "[steve: Set the time to 1000]", looks like chat from them
            if (translate === 'chat.type.admin') return;
            if (serverProxy.getNumOtherAgents() > 0) return;
            // only respond to open chat messages when there are no other agents
            void respondFunc(username, message).catch(error => console.error('Error handling message:', error));
        });

        // Set up auto-eat
        this.bot.autoEat.setOpts({
            priority: 'foodPoints',
            minHunger: 14,
            bannedFood: ["rotten_flesh", "spider_eye", "poisonous_potato", "pufferfish", "chicken"]
        });
        this.bot.autoEat.enableAuto();

        if (save_data?.self_prompt) {
            if (init_message) {
                await this.history.add('system', init_message);
            }
            await selfPrompterOf(this).handleLoad(save_data.self_prompt, save_data.self_prompting_state);
        }
        if (note) this.bot.modes.behavior_log += note + '\n';
        const last_sender = save_data?.last_sender;
        if (last_sender) this.last_sender = last_sender;
        // A bot it was talking to that is in the game picks the conversation up. Otherwise (no last sender, or
        // one not in the game yet, as when agents of a session start one after another) the start-up message
        // is used.
        if (last_sender && convoManager.otherAgentInGame(last_sender)) {
            const msg_package = {
                message: `You have restarted and this message is auto-generated. Continue the conversation with me.`,
                start: true,
                resumed: true
            };
            convoManager.receiveFromBot(last_sender, msg_package);
        }
        else {
            // A goal saved while it waited for a conversation: with none to end, nothing else starts it again.
            if (selfPrompterOf(this).isPaused() && !convoManager.inConversation()) selfPrompterOf(this).start();
            if (init_message) {
                await this.handleMessage('system', init_message, 2);
            }
            else if (!note) {
                this.openChat("Hello world! I am "+this.name);
            }
        }
    }

    requestInterrupt() {
        this.bot.interrupt_code = true;
        for (const stop of [() => this.bot.stopDigging(), () => this.bot.collectBlock.cancelTask(),
            () => this.bot.pathfinder.setGoal(null), () => this.bot.clearControlStates(),
            () => this.bot.pvp.stop(), () => this.bot.stopFishing?.(),
            () => this.bot.currentWindow ? this.bot.closeWindow(this.bot.currentWindow) : null]) {
            try { Promise.resolve(stop()).catch(error => console.warn('Action cleanup:', error.message)); }
            catch (error) { console.warn('Action cleanup:', error.message); }
        }
    }

    clearBotLogs() {
        this.bot.output = '';
        this.bot.interrupt_code = false;
    }

    shutUp() {
        this.agentSystem?.hold();
        this.shut_up = true;
        // A paused goal too, and before the conversations end: their end is what starts a paused goal again.
        if (!selfPrompterOf(this).isStopped()) {
            selfPrompterOf(this).stop(false);
        }
        convoManager.endAllConversations();
    }

    async handleMessage(source, message, max_responses=null, onResult=null) {
        const legacyStopGeneration = this.legacyStopGeneration;
        const selfPrompter = selfPrompterOf(this);
        if (!source || !message) {
            console.warn('Received empty message from', source);
            return false;
        }
        if (await offerMessage(this, source, message)) return true;
        return await this._handleMessage(source, message, max_responses, onResult, legacyStopGeneration, selfPrompter);
    }

    /** handleMessage once no module has taken the message, which was offered where it came in. */
    async _handleMessage(source, message, max_responses=null, onResult=null, legacyStopGeneration=this.legacyStopGeneration,
        selfPrompter=selfPrompterOf(this)) {
        const self_prompt = source === 'system' || source === this.name;
        const from_other_bot = convoManager.isOtherAgent(source);

        if (!self_prompt && !from_other_bot) { // from user, check for forced commands
            const user_command_name = containsCommand(message, this);
            if (user_command_name) {
                if (!commandExists(user_command_name, this)) {
                    fireAndForget(() => this.routeResponse(source, `Command '${user_command_name}' does not exist.`), 'Error routing response');
                    return false;
                }
                await this.runUserCommand(source, user_command_name, () => executeCommand(this, message), message);
                return true;
            }
        }

        if (from_other_bot)
            this.last_sender = source;

        // Now translate the message
        message = await handleEnglishTranslation(message);
        console.log('received message from', source, ':', message);
        this.storeMessage(source, message);
        return await this.answerMessage(source, message, max_responses, legacyStopGeneration, onResult, selfPrompter);
    }

    /** Puts a message into history, after what the bot did since the last one (the behavior log). */
    storeMessage(source, message) {
        let behavior_log = this.bot.modes.flushBehaviorLog().trim();
        if (behavior_log.length > 0) {
            const MAX_LOG = 500;
            if (behavior_log.length > MAX_LOG) {
                behavior_log = '...' + behavior_log.substring(behavior_log.length - MAX_LOG);
            }
            behavior_log = 'Recent behaviors log: \n' + behavior_log;
            this.history.add('system', behavior_log);
        }
        this.history.add(source, message);
        fireAndForget(() => this.history.save(), 'Failed to save history');
    }

    /**
     * Prompts the model to answer source's message, which is already in history, and carries out the commands
     * it gives. It is the agent's turn at the message (TURN, turn/points.js), which the modules stand round.
     * @param {number|null} max_responses - how many model turns it may take; null for settings.max_commands.
     * @param {number} legacyStopGeneration - legacyStopGeneration when the message came in; a stop since then
     * ends the answer.
     * @param {Function|null} onResult - called with how the answer went (see handleMessage).
     * @param {object} selfPrompter - the self-prompter when the message came in. A goal's turn is interrupted
     * through the one that began it, which the slot no longer answers with once the module is off the agent.
     * @returns {Promise<boolean>} whether the model used a command.
     */
    answerMessage(source, message, max_responses=null, legacyStopGeneration=this.legacyStopGeneration, onResult=null,
        selfPrompter=selfPrompterOf(this)) {
        this._answerTurn ??= (...args) => this._answerMessage(...args);
        return takeTurn(this, this._answerTurn, source, message, max_responses, legacyStopGeneration, onResult, selfPrompter);
    }

    async _answerMessage(source, message, max_responses, legacyStopGeneration, onResult, selfPrompter) {
        let used_command = false;
        if (max_responses === null) {
            max_responses = settings.max_commands === -1 ? Infinity : settings.max_commands;
        }
        if (max_responses === -1) {
            max_responses = Infinity;
        }
        const self_prompt = source === 'system' || source === this.name;
        const from_other_bot = convoManager.isOtherAgent(source);

        const checkInterrupt = () => legacyStopGeneration !== this.legacyStopGeneration ||
            selfPrompter.shouldInterrupt(self_prompt) || this.shut_up || convoManager.responseScheduledFor(source);

        if (!self_prompt && selfPrompter.isActive()) // message is from user during self-prompting
            max_responses = 1; // force only respond to this message, then let self-prompting take over
        if (this.agentSystem) {
            this.prompting = (this.prompting ?? 0) + 1;
            try {
                return await this.agentSystem.handleMessage(source, message, checkInterrupt, max_responses, onResult);
            } finally {
                this.prompting = Math.max(0, (this.prompting ?? 1) - 1);
            }
        }
        const turn = ++this.legacyTurns;
        const ended = () => checkInterrupt() || turn < this.legacyStoppedBefore;
        let just_stopped = false;
        // An answer whose commands get nowhere ends, however many max_commands allows, as one on native tools does.
        const stallGuard = new ToolStallGuard(this, { isAction: name => isAction('!' + name, this) });
        let stallKind = null, progressed = false;
        const watch = async (command_name, command, result) => {
            const verdict = stallGuard.record({ name: command_name.substring(1), arguments: { command } }, result);
            progressed ||= verdict.progressed;
            stallKind = verdict.stallKind;
            if (verdict.warning && !stallKind) await this.history.add('system', verdict.warning);
        };
        for (let i=0; i<max_responses && !stallKind; i++) {
            if (ended()) break;
            let history = this.history.getHistory();
            this.prompting = (this.prompting ?? 0) + 1;
            let res;
            try {
                res = await this.prompter.promptConvo(history, !self_prompt && !from_other_bot);
            } finally {
                this.prompting = Math.max(0, (this.prompting ?? 1) - 1);
            }
            if (ended()) break;

            console.log(`${this.name} full response to ${source}: ""${res}""`);

            if (res.trim().length === 0) {
                console.warn('no response')
                break; // empty response ends loop
            }

            let command_name = containsCommand(res, this);

            if (command_name) { // contains query or command
                res = truncCommandMessage(res, this); // everything after the command is ignored
                await this.history.add(this.name, res);
                if (ended()) break;
                const command = res.slice(wordsBeforeCommand(res, this).length);
                
                if (!commandExists(command_name, this)) {
                    const missing = `Command ${command_name} does not exist.`;
                    await this.history.add('system', missing);
                    console.warn('Agent hallucinated command:', command_name)
                    await watch(command_name, command, toolResult('failed', missing));
                    continue;
                }

                if (checkInterrupt()) break;
                selfPrompter.handleUserPromptedCmd(self_prompt, isAction(command_name, this));

                if (settings.show_command_syntax === "full") {
                    fireAndForget(() => this.routeResponse(source, res), 'Error routing response');
                }
                else if (settings.show_command_syntax === "shortened") {
                    // show only "used !commandname"
                    let pre_message = wordsBeforeCommand(res, this).trim();
                    let chat_message = `*used ${command_name.substring(1)}*`;
                    if (pre_message.length > 0)
                        chat_message = `${pre_message}  ${chat_message}`;
                    fireAndForget(() => this.routeResponse(source, chat_message), 'Error routing response');
                }
                else {
                    // no command at all
                    let pre_message = wordsBeforeCommand(res, this).trim();
                    if (pre_message.trim().length > 0)
                        fireAndForget(() => this.routeResponse(source, pre_message), 'Error routing response');
                }

                // A model's stop halts the bot and ends the answers begun before this one, which would go on with
                // what was stopped. This one goes on: the stop may be the first half of what was asked. A model
                // that only says stop once more has nothing to add.
                if (command_name === '!stop') {
                    if (just_stopped) break;
                    this.legacyStoppedBefore = Math.max(this.legacyStoppedBefore, turn);
                }
                just_stopped = command_name === '!stop';
                let execute_res = await carryOutCommand(this, command_name, res, ended);

                console.log('Agent executed:', command_name, 'and got:', execute_res);
                used_command = true;

                if (execute_res) {
                    await this.history.add('system', readByModel(this, execute_res));
                    // The guard goes by the command's own words: a note added once would make a repeat look new.
                    await watch(command_name, command, asToolResult(execute_res));
                }
                else {
                    // One with nothing to report can have changed what is saved all the same: !stfu ends the goal.
                    fireAndForget(() => this.history.save(), 'Failed to save history');
                    break;
                }
            }
            else { // conversation response
                await this.history.add(this.name, res);
                // A failed request is said in open chat, for people to see. Told to another bot it would be answered,
                // and two bots whose requests fail would tell each other so without end.
                if (isFailureReply(res) && this.botListening(source)) fireAndForget(() => this.openChat(res), 'Error sending chat');
                else fireAndForget(() => this.routeResponse(source, res), 'Error routing response');
                fireAndForget(() => this.history.save(), 'Failed to save history');
                break;
            }
            
            fireAndForget(() => this.history.save(), 'Failed to save history');
        }

        // Whoever asked is told that it ended; of what the bot does by itself nothing is said. Another bot would answer,
        // so to one it is said in open chat instead, for people to see.
        if (stallKind && !self_prompt && !ended()) {
            const words = stallMessage(stallKind);
            await this.history.add(this.name, words);
            if (this.botListening(source)) fireAndForget(() => this.openChat(words), 'Error sending chat');
            else fireAndForget(() => this.routeResponse(source, words), 'Error routing response');
            fireAndForget(() => this.history.save(), 'Failed to save history');
        }
        if (typeof onResult === 'function')
            onResult(stallKind ? {stalled:true,stallKind,usedTool:used_command,progressed} : {stalled:false,usedTool:used_command,progressed:used_command});
        return used_command;
    }

    /**
     * Runs one command for a player or the MindServer page without asking the model. It is the agent's turn (TURN,
     * turn/points.js), for whoever gave it.
     * @param {string} source - who gave it.
     * @param {string} commandName - the command's name, with its '!'.
     * @param {() => Promise<any>} run - runs the command and returns what it reported.
     * @param {string|null} message - what was typed, for a newAction's prompt context.
     * @returns {Promise<any>} what the command reported.
     */
    runUserCommand(source, commandName, run, message = null) {
        this._commandTurn ??= (...args) => this._runUserCommand(...args);
        return takeTurn(this, this._commandTurn, source, commandName, run, message);
    }

    async _runUserCommand(source, commandName, run, message) {
        this.cancelWaitingAnswer();
        if (commandName === '!stop') this.agentSystem?.hold();
        else if (['!restart', '!clearChat'].includes(commandName)) this.agentSystem?.cancelTask();
        if (commandName === '!stop' && !this.agentSystem) this.legacyStopGeneration++;
        fireAndForget(() => this.routeResponse(source, `*${source} used ${commandName.substring(1)}*`), 'Error routing response');
        // The model does not see a command someone else runs on it unless it is in the recent behaviors log.
        if (this.bot?.modes && typeof this.bot.modes.behavior_log === 'string') {
            this.bot.modes.behavior_log += `${source} ran the command ${commandName.substring(1)} on you.\n`;
        }
        if (commandName === '!newAction') {
            // all user-initiated commands are ignored by the bot except for this one
            // add the preceding message to the history to give context for newAction. A bare prompt (a
            // caller that did not build the command text) is saved in command form so $CODE_DOCS finds it.
            const text = typeof message === 'string' && containsCommand(message, this) === '!newAction'
                ? message : `!newAction(${JSON.stringify(typeof message === 'string' ? message : '')})`;
            await this.history.add(source, text);
        }
        let result;
        try {
            result = await run();
        } finally {
            // The command can have changed what is saved: a goal set or ended, the work stopped, the chat cleared. A bot
            // that crashed before its next save would go back to how it was. Before the spawn there is nothing to save
            // yet: what was saved last time is still to be taken up, and would be written over.
            if (this.spawned) fireAndForget(() => this.history.save(), 'Failed to save history');
        }
        if (result)
            fireAndForget(() => this.routeResponse(source, result), 'Error routing response');
        return result;
    }

    /** The bot that hears what is said in answer to `to_player`, when that is one it is in conversation with; else null. */
    botListening(to_player) {
        let self_prompt = to_player === 'system' || to_player === this.name;
        if (self_prompt && this.last_sender) {
            // this is for when the agent is prompted by system while still in conversation
            // so it can respond to events like death but be routed back to the last sender
            to_player = this.last_sender;
        }
        return convoManager.isOtherAgent(to_player) && convoManager.inConversation(to_player) ? to_player : null;
    }

    /**
     * Says an answer to whoever it is for: to another bot's conversation when one is going on, else in open chat.
     * It goes out through REPLY (turn/points.js), which the modules stand round.
     * @returns {Promise<'chat'|'bot'|null>} where the words went; null when the bot is to be quiet
     */
    routeResponse(to_player, message) {
        this._routeReply ??= (...args) => this._routeResponse(...args);
        return sayReply(this, this._routeReply, to_player, message);
    }

    async _routeResponse(to_player, message) {
        if (this.shut_up) return null;
        const bot = this.botListening(to_player);
        if (bot) {
            // if we're in an ongoing conversation with the other bot, send the response to it
            convoManager.sendToBot(bot, message);
            return 'bot';
        }
        // otherwise, use open chat
        // note that to_player could be another bot, but if we get here the conversation has ended
        this._openChat(message);
        return 'chat';
    }

    /**
     * Says words in open chat, to no one in particular, through REPLY (turn/points.js).
     * @returns {Promise<'chat'|null>}
     */
    openChat(message) {
        this._openReply ??= async (_to, words) => { await this._openChat(words); return 'chat'; };
        return sayReply(this, this._openReply, null, message);
    }

    // Most callers do not wait for it, so a failure (the translation, or a chat the
    // connection can't take) is logged here and never rejects: a message that was not said stops nothing else.
    async _openChat(message) {
        try {
            await this._sendOpenChat(message);
        } catch (error) {
            console.error('Failed to send chat:', error?.message ?? error);
        }
    }

    async _sendOpenChat(message) {
        let to_translate = message;
        let remaining = '';
        let command_name = containsCommand(message, this);
        let translate_up_to = command_name ? wordsBeforeCommand(message, this).length : -1;
        if (translate_up_to != -1) { // don't translate the command
            to_translate = to_translate.substring(0, translate_up_to);
            remaining = message.substring(translate_up_to);
        }
        message = [(await handleTranslation(to_translate)).trim(), remaining].filter(part => part).join(' ');
        // newlines are interpreted as separate chats, which triggers spam filters. replace them with spaces
        message = message.replaceAll('\n', ' ');
        // a long message goes out in pieces, and a piece starting with '/' would run as a command.
        // mineflayer cuts chat every 256 characters, or 100 on versions before 1.11.
        message = keepChatPiecesPlain(message, this.bot.supportFeature?.('lessCharsInChat') ? 100 : 256);
        const limit = settings.max_ingame_chat_chars ?? 1000;
        const inGameMessage = message.length > limit && limit > 0
            ? message.substring(0, limit - 3) + '...' : message;

        if (settings.speak) speak(to_translate, this.prompter.profile.speak_model);
        if (settings.only_chat_with.length > 0) {
            for (let username of settings.only_chat_with) {
                this.bot.whisper(username, inGameMessage);
            }
            sendOutputToServer(this.name, message);
        }
        else {
            if (settings.chat_ingame) {this.bot.chat(inGameMessage);}
            sendOutputToServer(this.name, message);
        }
    }

    /**
     * The one way in for what players say: in-game chat, whispers, and chat sent from the MindServer page.
     * Each message passes here once, in the order it was said, and is offered to the modules first (MESSAGE,
     * turn/points.js): one may take it, and it goes no further. Other chat goes into history at once, and the
     * listen_cooldown only decides when the model answers: settings.listen_cooldown milliseconds after the
     * first message, once, for everything said in that time. A typed !command runs at once, and so does a plain
     * "stop" on native tools, which needs no model. A command from a player or the MindServer page cancels an
     * answer still waiting (cancelWaitingAnswer), so an older message is never answered after a newer command such
     * as !stop; what was said stays in history. A stop the model runs cancels nothing: the message waiting came
     * after the one the model is at work on.
     * @returns {Promise<any>} settles once the message is handled; for a command, once it has run.
     */
    async receiveMessage(source, message) {
        // Translating, and the modules' look at it, can take a while; the chain makes each message wait for the
        // one said before it.
        const offered = this.intake.then(async () => {
            const text = await handleEnglishTranslation(message);
            return { text, taken: await offerMessage(this, source, text) };
        });
        this.intake = offered.catch(() => {});
        const { text, taken } = await offered;
        if (taken) return true;
        message = text;

        if (containsCommand(message, this)) {
            this.cancelWaitingAnswer();
            return await this._handleMessage(source, message);
        }
        console.log('received message from', source, ':', message);
        this.storeMessage(source, message);
        if (this.agentSystem?.isPlainStop(message)) {
            this.cancelWaitingAnswer();
            return await this.answerMessage(source, message);
        }
        const cooldown = settings.listen_cooldown ?? 1000;
        if (!(cooldown > 0)) return await this.answerMessage(source, message);

        // History has every line, but a Brain reads only the message it is given, so it is given them all. The
        // answer goes to who spoke last; what someone else said has their name before it.
        const said = this.waiting_answer?.said ?? [];
        said.push({ source, message });
        this.waiting_answer = { source, said };
        if (this.player_message_timer) return;
        const generation = this.player_message_generation;
        this.player_message_timer = setTimeout(() => {
            this.player_message_timer = null;
            const waiting = this.waiting_answer;
            this.waiting_answer = null;
            if (!waiting || generation !== this.player_message_generation) return;
            this.answerMessage(waiting.source, waiting.said.map(line =>
                line.source === waiting.source ? line.message : `${line.source}: ${line.message}`).join('\n'))
                .catch(error => console.error('Error handling message:', error));
        }, cooldown);
    }

    /** Drops the answer still waiting on the listen_cooldown, if any. What was said is already in history. */
    cancelWaitingAnswer() {
        this.player_message_generation = (this.player_message_generation ?? 0) + 1;
        if (this.player_message_timer) {
            clearTimeout(this.player_message_timer);
            this.player_message_timer = null;
        }
        this.waiting_answer = null;
    }

    startEvents() {
        // Custom events
        this.bot.on('time', () => {
            if (this.bot.time.timeOfDay == 0)
            this.bot.emit('sunrise');
            else if (this.bot.time.timeOfDay == 6000)
            this.bot.emit('noon');
            else if (this.bot.time.timeOfDay == 12000)
            this.bot.emit('sunset');
            else if (this.bot.time.timeOfDay == 18000)
            this.bot.emit('midnight');
        });

        let prev_health = this.bot.health;
        this.bot.lastDamageTime = 0;
        this.bot.lastDamageTaken = 0;
        this.bot.on('health', () => {
            if (this.bot.health < prev_health) {
                this.bot.lastDamageTime = Date.now();
                this.bot.lastDamageTaken = prev_health - this.bot.health;
            }
            prev_health = this.bot.health;
        });
        // Logging callbacks
        this.bot.on('error' , (err) => {
            console.error('Error event!', err);
        });
        // Use connection handler for runtime disconnects
        this.bot.on('end', (reason) => {
            if (!this._disconnectHandled) {
                const { msg } = handleDisconnection(this.name, reason);
                this.cleanKill(msg);
            }
        });
        this.bot.on('death', () => {
            // The hit that killed the bot is no danger to it once it has respawned: self_preservation
            // reads these to tell that the bot is dying.
            this.bot.lastDamageTime = 0;
            this.bot.lastDamageTaken = 0;
            this.agentSystem?.died();
            this.actions.cancelResume();
            this.actions.stop().catch(error => console.error('Error stopping after death:', error));
        });
        this.bot.on('spawn', () => this.agentSystem?.respawned());
        this.bot.on('kicked', (reason) => {
            if (!this._disconnectHandled) {
                const { msg } = handleDisconnection(this.name, reason);
                this.cleanKill(msg);
            }
        });
        this.bot.on('messagestr', async (message, _, jsonMsg) => {
            if (jsonMsg.translate && jsonMsg.translate.startsWith('death')
                && nameAtStart(message, [this.name, ...Object.keys(this.bot.players ?? {})]) === this.name) {
                console.log('Agent died: ', message);
                let death_pos = this.bot.entity.position;
                this.memory_bank.rememberPlace('last_death_position', death_pos.x, death_pos.y, death_pos.z);
                try { await this.history.save(); }
                catch (error) { console.error('Error saving history after death:', error); }
                let death_pos_text = null;
                if (death_pos) {
                    death_pos_text = `x: ${death_pos.x.toFixed(2)}, y: ${death_pos.y.toFixed(2)}, z: ${death_pos.z.toFixed(2)}`;
                }
                const dimension = this.bot.game.dimension;
                const note = `You died at position ${death_pos_text || "unknown"} in the ${dimension} dimension with the final message: '${message}'. Your place of death is saved as 'last_death_position'. Previous actions were stopped.`;
                try {
                    if (this.agentSystem) await this.agentSystem.recordWorldEvent(note);
                    else await this.handleMessage('system', `${note} You have respawned and can return if needed.`);
                } catch (error) {
                    console.error('Error handling death message:', error);
                }
            }
        });
        this.bot.on('idle', () => {
            this.bot.clearControlStates();
            this.bot.pathfinder.stop(); // clear any lingering pathfinder
            this.bot.modes.unPauseAll();
            setTimeout(() => {
                if (this.isIdle()) {
                    this.actions.resumeAction();
                }
            }, 1000);
        });

        // This update loop ensures that each update() is called one at a time, even if it takes longer than the interval
        const INTERVAL = 300;
        let last = Date.now();
        setTimeout(async () => {
            // The loop stops once the agent is exiting, so no mode acts on the world while the modules save.
            while (!this._exiting) {
                let start = Date.now();
                // one error in a mode ended this loop for good, and with it every mode
                try {
                    await this.update(start - last);
                } catch (err) {
                    console.error('Error in the agent update loop:', err);
                }
                let remaining = INTERVAL - (Date.now() - start);
                if (remaining > 0) {
                    await new Promise((resolve) => setTimeout(resolve, remaining));
                }
                last = start;
            }
        }, INTERVAL);

        this.bot.emit('idle');
    }

    async update(delta) {
        this.agentSystem?.tick();
        await this.bot.modes.update();
        pushPositionIfMoved(this);
    }

    isIdle() {
        // an action that is waiting for another to stop is about to run: the gap between the two is not idleness
        return !this.taskAgent?.is_running && !this.actions.executing && !this.actions.waitingToStart;
    }

    /**
     * What the agent is doing now: acting on an action, waiting on the model, working on its goal, or idle.
     * @returns {{status: string, action?: string}}
     */
    getStatus() {
        if (!this.isIdle()) return { status: 'acting', action: (this.actions.currentActionLabel || 'an action').replace(/^(action|mode):/, '') };
        if ((this.prompting ?? 0) > 0) return { status: 'thinking' };
        if (selfPrompterOf(this).isActive()) return { status: 'acting', action: 'its goal' };
        return { status: 'idle' };
    }

    // Ends the process when the bot is kicked, its connection ends, or it can't connect. Handled once, for
    // whichever of those comes first. A bot that has spawned exits through cleanKill, which saves the
    // session's history first; one that never spawned has nothing new to save, and leaves the history
    // file as it was. Returns when the process has been told to exit.
    // One that the server never let in, for a reason that can pass by itself, exits with SERVER_AWAY.
    onDisconnect(event, reason) {
        if (this._disconnectHandled) return this._exiting;
        this._disconnectHandled = true;

        // The end of a connection that failed says less than the error before it.
        if (event === 'Disconnected' && !this.joined && this.connection_error) reason = this.connection_error;
        // handleDisconnection logs the reason to the console and the MindServer.
        const { msg, isFatal } = handleDisconnection(this.name, reason);
        if (this.spawned) {
            try {
                this.cleanKill(msg);
            } catch (error) {
                console.error(`[onDisconnect] ${this.name}: failed to save before exiting`, error?.message || error);
            }
        }
        return this.exit(!this.joined && !isFatal ? SERVER_AWAY : 1, msg);
    }

    // Ends the process, once the modules have done what they must first (saving their files), which is waited
    // for up to a deadline. The first call decides the exit code and the reason the modules are
    // told; a later one waits for the same exit.
    exit(code = 1, reason = null) {
        if (this._exiting) return this._exiting;
        // Held before anything is stopped or ended: a module that reaches the exit again from its own end (through
        // cleanKill, say) waits for this one, and its exit code does not get in first.
        let begun;
        this._exiting = new Promise(resolve => { begun = resolve; });
        // Once an exit starts the bot does nothing more: the update loop (and with it the modes) stops, and the
        // action running now is stopped, so nothing the bot does lands after the history was saved.
        try {
            this.actions?.cancelResume?.();
            this.actions?.stop?.()?.catch?.(() => {});
        } catch (error) { console.error(`[exit] ${this.name}: could not stop the action running`, error?.message || error); }
        begun(endModules(this, { reason })
            .catch(error => console.error(`[exit] ${this.name}: the modules did not end cleanly`, error?.message || error))
            .then(() => process.exit(code)));
        return this._exiting;
    }

    // A process that ends any other way (an uncaught error, a `process.exit` somewhere else) waits for nothing.
    // The modules are still told of the end as it goes, so what they do at once is done: world memory's last
    // save is synchronous, and is written. After `exit` this does nothing, as the end comes once.
    endModulesOnExit(proc = process) {
        proc.once('exit', () => endModulesNow(this));
    }

    // A stop asked for from outside the process (the MindServer stops an agent with SIGINT, a service manager
    // with SIGTERM) ends it as a disconnect does: through cleanKill, which saves the session's history first,
    // and through exit, which lets the modules save their files. Exit code 0, so the process is not taken for
    // crashed and started again. A bot that never spawned has no history to save, and only its modules end.
    exitOnStopSignals(proc = process) {
        for (const signal of ['SIGINT', 'SIGTERM']) {
            proc.once(signal, () => (this.spawned ? this.cleanKill(`Stopped (${signal}).`, 0) : this.exit(0, `Stopped (${signal}).`)));
        }
    }

    cleanKill(msg='Killing agent process...', code=1) {
        this.agentSystem?.cancelTask();
        console.error(`[cleanKill] ${this.name}: ${msg} (exit code ${code})`);
        this.history.add('system', msg);
        // The connection is already gone when cleanKill runs from an 'end'/'kicked'
        // handler, so bot.chat may not be callable. Throwing here would skip
        // history.save() and process.exit(), leaving the agent in a broken state.
        try {
            if (typeof this.bot?.chat === 'function') {
                this.bot.chat(code > 1 ? 'Restarting.': 'Exiting.');
            }
        } catch (error) {
            console.error(`[cleanKill] ${this.name}: failed to send exit message`, error?.message || error);
        }
        // Runs the save now, so the file is written before the exit starts; a failed one does not stop the exit.
        fireAndForget(() => this.history.save(), 'Failed to save history');
        return this.exit(code, msg);
    }
}
