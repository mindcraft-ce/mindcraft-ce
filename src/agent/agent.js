import { History } from './history.js';
import { Coder } from './coder.js';
import { VisionInterpreter } from './vision/vision_interpreter.js';
import { Prompter } from '../models/prompter.js';
import { initModes } from './modes.js';
import { initBot } from '../utils/mcdata.js';
import { installReflexes } from './reflexes.js';
import { isHostile } from './library/mobs.js';
import * as world from './library/world.js';
import { containsCommand, commandExists, executeCommand, truncCommandMessage, isAction, blacklistCommands } from './commands/index.js';
import { ActionManager } from './action_manager.js';
import { MemoryBank } from './memory_bank.js';
import { SelfPrompter } from './self_prompter.js';
import convoManager from './conversation.js';
import { handleTranslation, handleEnglishTranslation } from '../utils/translator.js';
import { keepChatPiecesPlain } from '../utils/text.js';
import { addBrowserViewer } from './vision/browser_viewer.js';
import { serverProxy, sendOutputToServer } from './mindserver_proxy.js';
import settings from './settings.js';
import { speak } from './speak.js';
import { AgentSystem } from './agents/system.js';
import { DecisionService } from './decisions.js';
import { log, validateNameFormat, handleDisconnection } from './connection_handler.js';
import { pushPositionIfMoved } from './topography/service.js';
import { Feed } from './topography/feed.js';
import { installFairPlay } from './fairplay/install.js';
import { installWorldMemory } from './memory/index.js';

/** The chat command that applies a profile's skin, or null when the profile doesn't set one. */
export function skinCommand(profile) {
    return profile?.skin ? `/skin set URL ${profile.skin.model} ${profile.skin.path}` : null;
}

export class Agent {
    legacyStopGeneration = 0;
    // Where Cartography's map feed takes its chunks from (the `source` option in topography/feed.js).
    // Set before start(); null keeps the default, the columns the server has sent the bot.
    feedSource = null;
    // What players said within settings.listen_cooldown of each other, waiting to be answered together.
    player_messages = [];
    player_message_timer = null;
    player_message_generation = 0;

    async start(load_mem=false, init_message=null, count_id=0, note=null) {
        this.last_sender = null;
        this.count_id = count_id;
        this.prompting = 0;
        this._disconnectHandled = false;
        if (this.player_message_timer) clearTimeout(this.player_message_timer);
        this.player_message_generation = (this.player_message_generation ?? 0) + 1;
        this.player_messages = [];
        this.player_message_timer = null;

        // Initialize components
        this.actions = new ActionManager(this);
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
        this.self_prompter = new SelfPrompter(this);
        this.decisions = new DecisionService(this, this.prompter.profile.decisions ?? settings.decisions);
        convoManager.initAgent(this);
        if (this.prompter.use_tools) this.agentSystem = new AgentSystem(this);
        await this.prompter.initExamples();

        let save_data = null;
        if (load_mem) {
            save_data = this.history.load();
        }
        this.blocked_actions = settings.blocked_actions || [];
        blacklistCommands(this.blocked_actions);

        console.log(this.name, 'logging into minecraft...');
        this.bot = initBot(this.name);
        installReflexes(this.bot);
        this.bot.on('mining_progress', ({message}) => this.actions.reportProgress(message));
        // The feed owns the chunk events and the seen ledger (see topography/feed.js).
        this.feed = new Feed(this, { source: this.feedSource });
        this.seen = this.feed.seen;
        try { this.feed.attach(this.bot); } catch (e) { console.warn('[topography] chunk feed:', e?.message || e); }
        
        // Bind events
        this.bot.once('kicked', (reason) => this.onDisconnect('Kicked', reason));
        this.bot.once('end', (reason) => this.onDisconnect('Disconnected', reason));
        this.bot.on('error', (err) => {
            if (String(err).includes('Duplicate') || String(err).includes('ECONNREFUSED')) {
                 this.onDisconnect('Error', err);
            } else {
                 log(this.name, `[LoginGuard] Connection Error: ${String(err)}`);
            }
        });

        initModes(this);
        // World memory (off unless settings.world_memory says otherwise): the bot remembers what it has seen.
        // Before fair play, which then sees with memory's eyes and finds what the bot remembers as well.
        installWorldMemory(this);
        // Fair play (off unless settings.fair_play says otherwise): on spawn, every world search answers
        // only from what the bot can see.
        installFairPlay(this);

        this.bot.on('login', () => {
            console.log(this.name, 'logged in!');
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
            process.exit(1);
        }, spawnTimeoutDuration * 1000);
        this.bot.once('spawn', async () => {
            try {
                clearTimeout(spawnTimeout);
                // From here on the session's history is worth saving if the connection drops.
                this.spawned = true;
                addBrowserViewer(this.bot, count_id);
                console.log('Initializing vision intepreter...');
                this.vision_interpreter = new VisionInterpreter(this, settings.allow_vision);

                // wait for a bit so stats are not undefined
                await new Promise((resolve) => setTimeout(resolve, 1000));
                
                console.log(`${this.name} spawned.`);
                this.clearBotLogs();
              
                this._setupEventHandlers(save_data, init_message, note);
                this.startEvents();

            } catch (error) {
                console.error('Error in spawn event:', error);
                process.exit(0);
            }
        });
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
                    let translation = await handleEnglishTranslation(message);
                    await this.gatherMessage(username, translation);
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

        // (z1) not in a fight. A meal takes the sword out of the hand and stands the bot still for 1.6 s, and the
        // auto-eat started one at 14 food with a zombie in its face. It waits until nothing hostile is in reach
        // and no fight is on; a bot that is starving eats all the same. Entity lookups go through world.js so
        // fair play applies here too.
        const eat = this.bot.autoEat?.eat;
        if (typeof eat === 'function') {
            this.bot.autoEat.eat = async (...args) => {
                const bot = this.bot;
                if (bot.food > 6 && bot.entity) {
                    if (bot.in_combat || this.actions?.currentActionLabel === 'action:attack'
                        || this.actions?.currentActionLabel === 'action:attackPlayer') return false;
                    if (world.getNearbyEntities(bot, 6).some(entity => entity !== bot.entity && isHostile(entity))) return false;
                }
                return await eat.apply(this.bot.autoEat, args);
            };
        }

        if (save_data?.self_prompt) {
            if (init_message) {
                await this.history.add('system', init_message);
            }
            await this.self_prompter.handleLoad(save_data.self_prompt, save_data.self_prompting_state);
        }
        if (note) this.bot.modes.behavior_log += note + '\n';
        if (save_data?.last_sender) {
            this.last_sender = save_data.last_sender;
            if (convoManager.otherAgentInGame(this.last_sender)) {
                const msg_package = {
                    message: `You have restarted and this message is auto-generated. Continue the conversation with me.`,
                    start: true
                };
                convoManager.receiveFromBot(this.last_sender, msg_package);
            }
        }
        else if (init_message) {
            await this.handleMessage('system', init_message, 2);
        }
        else if (!note) {
            this.openChat("Hello world! I am "+this.name);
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
        this.agentSystem?.cancelTask();
        this.shut_up = true;
        if (this.self_prompter.isActive()) {
            this.self_prompter.stop(false);
        }
        convoManager.endAllConversations();
    }

    async handleMessage(source, message, max_responses=null, onResult=null) {
        const legacyStopGeneration = this.legacyStopGeneration;
        if (!source || !message) {
            console.warn('Received empty message from', source);
            return false;
        }

        let used_command = false;
        if (max_responses === null) {
            max_responses = settings.max_commands === -1 ? Infinity : settings.max_commands;
        }
        if (max_responses === -1) {
            max_responses = Infinity;
        }

        const self_prompt = source === 'system' || source === this.name;
        const from_other_bot = convoManager.isOtherAgent(source);

        if (!self_prompt && !from_other_bot) { // from user, check for forced commands
            const user_command_name = containsCommand(message);
            if (user_command_name) {
                if (!commandExists(user_command_name)) {
                    this.routeResponse(source, `Command '${user_command_name}' does not exist.`);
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

        const checkInterrupt = () => legacyStopGeneration !== this.legacyStopGeneration ||
            this.self_prompter.shouldInterrupt(self_prompt) || this.shut_up || convoManager.responseScheduledFor(source);
        
        let behavior_log = this.bot.modes.flushBehaviorLog().trim();
        if (behavior_log.length > 0) {
            const MAX_LOG = 500;
            if (behavior_log.length > MAX_LOG) {
                behavior_log = '...' + behavior_log.substring(behavior_log.length - MAX_LOG);
            }
            behavior_log = 'Recent behaviors log: \n' + behavior_log;
            await this.history.add('system', behavior_log);
        }

        // Handle other user messages
        await this.history.add(source, message);
        this.history.save();

        if (!self_prompt && this.self_prompter.isActive()) // message is from user during self-prompting
            max_responses = 1; // force only respond to this message, then let self-prompting take over
        if (this.agentSystem) {
            this.prompting = (this.prompting ?? 0) + 1;
            try {
                return await this.agentSystem.handleMessage(source, message, checkInterrupt, max_responses, onResult);
            } finally {
                this.prompting = Math.max(0, (this.prompting ?? 1) - 1);
            }
        }
        for (let i=0; i<max_responses; i++) {
            if (checkInterrupt()) break;
            let history = this.history.getHistory();
            this.prompting = (this.prompting ?? 0) + 1;
            let res;
            try {
                res = await this.prompter.promptConvo(history, !self_prompt && !from_other_bot);
            } finally {
                this.prompting = Math.max(0, (this.prompting ?? 1) - 1);
            }
            if (checkInterrupt()) break;

            console.log(`${this.name} full response to ${source}: ""${res}""`);

            if (res.trim().length === 0) {
                console.warn('no response')
                break; // empty response ends loop
            }

            let command_name = containsCommand(res);

            if (command_name) { // contains query or command
                res = truncCommandMessage(res); // everything after the command is ignored
                await this.history.add(this.name, res);
                
                if (!commandExists(command_name)) {
                    await this.history.add('system', `Command ${command_name} does not exist.`);
                    console.warn('Agent hallucinated command:', command_name)
                    continue;
                }

                if (checkInterrupt()) break;
                this.self_prompter.handleUserPromptedCmd(self_prompt, isAction(command_name));

                if (settings.show_command_syntax === "full") {
                    this.routeResponse(source, res);
                }
                else if (settings.show_command_syntax === "shortened") {
                    // show only "used !commandname"
                    let pre_message = res.substring(0, res.indexOf(command_name)).trim();
                    let chat_message = `*used ${command_name.substring(1)}*`;
                    if (pre_message.length > 0)
                        chat_message = `${pre_message}  ${chat_message}`;
                    this.routeResponse(source, chat_message);
                }
                else {
                    // no command at all
                    let pre_message = res.substring(0, res.indexOf(command_name)).trim();
                    if (pre_message.trim().length > 0)
                        this.routeResponse(source, pre_message);
                }

                // Stop this command chain as well as any legacy turn awaiting a reply.
                if (command_name === '!stop') this.legacyStopGeneration++;
                let execute_res = await executeCommand(this, res);

                console.log('Agent executed:', command_name, 'and got:', execute_res);
                used_command = true;

                if (execute_res)
                    await this.history.add('system', execute_res);
                else
                    break;
            }
            else { // conversation response
                await this.history.add(this.name, res);
                this.routeResponse(source, res);
                this.history.save();
                break;
            }
            
            this.history.save();
        }

        if (typeof onResult === 'function') onResult({stalled:false,usedTool:used_command,progressed:used_command});
        return used_command;
    }

    /**
     * Runs one command for a player or the MindServer page without asking the model.
     * @param {string} source - who gave it.
     * @param {string} commandName - the command's name, with its '!'.
     * @param {() => Promise<any>} run - runs the command and returns what it reported.
     * @param {string|null} message - what was typed, for a newAction's prompt context.
     * @returns {Promise<any>} what the command reported.
     */
    async runUserCommand(source, commandName, run, message = null) {
        if (['!stop', '!restart', '!clearChat'].includes(commandName)) this.agentSystem?.cancelTask();
        if (commandName === '!stop' && !this.agentSystem) this.legacyStopGeneration++;
        this.routeResponse(source, `*${source} used ${commandName.substring(1)}*`);
        // The model does not see a command someone else runs on it unless it is in the recent behaviors log.
        if (this.bot?.modes && typeof this.bot.modes.behavior_log === 'string') {
            this.bot.modes.behavior_log += `${source} ran the command ${commandName.substring(1)} on you.\n`;
        }
        if (commandName === '!newAction') {
            // all user-initiated commands are ignored by the bot except for this one
            // add the preceding message to the history to give context for newAction. A bare prompt (a
            // caller that did not build the command text) is saved in command form so $CODE_DOCS finds it.
            const text = typeof message === 'string' && containsCommand(message) === '!newAction'
                ? message : `!newAction(${JSON.stringify(typeof message === 'string' ? message : '')})`;
            await this.history.add(source, text);
        }
        const result = await run();
        if (result)
            this.routeResponse(source, result);
        return result;
    }

    async routeResponse(to_player, message) {
        if (this.shut_up) return;
        let self_prompt = to_player === 'system' || to_player === this.name;
        if (self_prompt && this.last_sender) {
            // this is for when the agent is prompted by system while still in conversation
            // so it can respond to events like death but be routed back to the last sender
            to_player = this.last_sender;
        }

        if (convoManager.isOtherAgent(to_player) && convoManager.inConversation(to_player)) {
            // if we're in an ongoing conversation with the other bot, send the response to it
            convoManager.sendToBot(to_player, message);
        }
        else {
            // otherwise, use open chat
            this.openChat(message);
            // note that to_player could be another bot, but if we get here the conversation has ended
        }
    }

    async openChat(message) {
        let to_translate = message;
        let remaining = '';
        let command_name = containsCommand(message);
        let translate_up_to = command_name ? message.indexOf(command_name) : -1;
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

        if (settings.only_chat_with.length > 0) {
            for (let username of settings.only_chat_with) {
                this.bot.whisper(username, inGameMessage);
            }
            sendOutputToServer(this.name, message);
        }
        else {
            if (settings.speak) {
                speak(to_translate, this.prompter.profile.speak_model);
            }
            if (settings.chat_ingame) {this.bot.chat(inGameMessage);}
            sendOutputToServer(this.name, message);
        }
    }

    /**
     * Takes what a player said. The model is asked settings.listen_cooldown milliseconds after the first message,
     * with everything said in that time before it as one prompt, so several messages in a row cost one answer.
     * A typed !command is not held back, and with a cooldown of 0 nothing is. An immediate command invalidates
     * any older batch waiting on the timer (putting what was said into history), so a delay can never make an
     * older message run after a newer command such as !stop.
     */
    async gatherMessage(source, message) {
        const cooldown = settings.listen_cooldown ?? 1000;
        const command = containsCommand(message);
        if (!(cooldown > 0) || command) {
            if (command) {
                const pending = this._invalidatePlayerMessages();
                for (const m of pending) await this.history.add(m.source, m.message);
            }
            return await this.handleMessage(source, message);
        }
        this.player_messages ??= [];
        this.player_messages.push({ source, message });
        const generation = this.player_message_generation;
        this.player_message_timer ??= setTimeout(async () => {
            this.player_message_timer = null;
            const messages = this.player_messages.splice(0);
            const last = messages.pop();
            if (!last || generation !== this.player_message_generation) return;
            try {
                // earlier messages go into history as they were said; the last one is what gets answered
                for (const m of messages) {
                    if (generation !== this.player_message_generation) return;
                    await this.history.add(m.source, m.message);
                }
                if (generation !== this.player_message_generation) return;
                await this.handleMessage(last.source, last.message);
            } catch (error) {
                console.error('Error handling message:', error);
            }
        }, cooldown);
    }

    /** Drops any chat batch waiting on the cooldown timer and returns its messages. */
    _invalidatePlayerMessages() {
        this.player_message_generation = (this.player_message_generation ?? 0) + 1;
        if (this.player_message_timer) {
            clearTimeout(this.player_message_timer);
            this.player_message_timer = null;
        }
        return (this.player_messages ?? []).splice(0);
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
            this.agentSystem?.cancelTask();
            this.actions.cancelResume();
            this.actions.stop().catch(error => console.error('Error stopping after death:', error));
        });
        this.bot.on('kicked', (reason) => {
            if (!this._disconnectHandled) {
                const { msg } = handleDisconnection(this.name, reason);
                this.cleanKill(msg);
            }
        });
        this.bot.on('messagestr', async (message, _, jsonMsg) => {
            if (jsonMsg.translate && jsonMsg.translate.startsWith('death') && message.startsWith(this.name)) {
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
            while (true) {
                let start = Date.now();
                // one error in a mode or the self prompter ended this loop for good, and with it every mode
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
        this.self_prompter.update(delta);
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
        if (this.self_prompter?.isActive?.()) return { status: 'acting', action: 'its goal' };
        return { status: 'idle' };
    }

    // Ends the process when the bot is kicked, its connection ends, or it can't connect. Handled once, for
    // whichever of those comes first. A bot that has spawned exits through cleanKill, which saves the
    // session's history first; one that never spawned has nothing new to save, and leaves the history
    // file as it was.
    onDisconnect(event, reason) {
        if (this._disconnectHandled) return;
        this._disconnectHandled = true;

        // handleDisconnection logs the reason to the console and the MindServer.
        const { msg } = handleDisconnection(this.name, reason);
        if (this.spawned) {
            try {
                this.cleanKill(msg);
            } catch (error) {
                console.error(`[onDisconnect] ${this.name}: failed to save before exiting`, error?.message || error);
            }
        }
        process.exit(1);
    }

    // A stop asked for from outside the process (the MindServer stops an agent with SIGINT, a service manager
    // with SIGTERM) ends it as a disconnect does: through cleanKill, which saves the session's history first.
    // Exit code 0, so the process is not taken for crashed and started again.
    exitOnStopSignals(proc = process) {
        for (const signal of ['SIGINT', 'SIGTERM']) {
            proc.once(signal, () => {
                if (this.spawned) this.cleanKill(`Stopped (${signal}).`, 0);
                else proc.exit(0);
            });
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
        this.history.save();
        process.exit(code);
    }
}
