import settings from './settings.js';
import { containsCommand } from './commands/index.js';
import { sendBotChatToServer } from './mindserver_proxy.js';
import { selfPrompterOf } from './self_prompting/points.js';

let agent;
let agent_names = [];
let agents_in_game = [];

function runDetached(operation, context) {
    Promise.resolve(operation).catch(error => {
        console.error(`${context}:`, error);
    });
}

export class Conversation {
    constructor(name) {
        this.name = name;
        this.active = false;
        this.ignore_until_start = false;
        this.resumed = false; // taken up again after a restart, and nothing sent yet
        this.blocked = false;
        this.in_queue = [];
        this.inMessageTimer = null;
        this.responseGeneration = 0;
    }

    clearTimer() {
        // Invalidate decisions still waiting on a model or self-prompter pause.
        this.responseGeneration++;
        if (this.inMessageTimer) {
            clearTimeout(this.inMessageTimer);
            this.inMessageTimer = null;
        }
    }

    reset() {
        this.clearTimer();
        this.active = false;
        this.ignore_until_start = false;
        this.resumed = false;
        this.in_queue = [];
    }

    end() {
        this.clearTimer();
        this.active = false;
        this.ignore_until_start = true;
        const full_message = compileInMessages(this);
        if (full_message.message.trim().length > 0) {
            runDetached(
                agent.history.add(this.name, full_message.message),
                `Failed to archive queued conversation with ${this.name}`
            );
        }
        // add the full queued messages to history, but don't respond

        if (agent.last_sender === this.name)
            agent.last_sender = null;
    }

    queue(message) {
        this.in_queue.push(message);
    }
}

// A conversation is ended by a message that carries this command, whichever way the bots call their tools: a bot on
// text commands writes it after its last words, and one on native tools has it sent for it.
const END_COMMAND = /!endConversation(?:\(\s*["']?([^"')]*)["']?\s*\))?/;

/** Whether a message to `name` ends the conversation with it. One that names another bot is about another conversation. */
function endsConversationWith(name, message) {
    const command = message.match(END_COMMAND);
    return !!command && (!command[1] || command[1] === name);
}

const WAIT_TIME_START = 30000;
class ConversationManager {
    constructor() {
        this.convos = {};
        this.activeConversation = null;
        this.awaiting_response = false;
        this.connection_timeout = null;
        this.wait_time_limit = WAIT_TIME_START;
    }

    initAgent(a) {
        agent = a;
    }

    _getConvo(name) {
        if (!this.convos[name])
            this.convos[name] = new Conversation(name);
        return this.convos[name];
    }

    _startMonitor() {
        clearInterval(this.connection_monitor);
        let wait_time = 0;
        let last_time = Date.now();
        this.connection_monitor = setInterval(() => {
            if (!this.activeConversation) {
                this._stopMonitor();
                return; // will clean itself up
            }

            let delta = Date.now() - last_time;
            last_time = Date.now();
            let convo_partner = this.activeConversation.name;

            if (this.awaiting_response && agent.isIdle()) {
                wait_time += delta;
                if (wait_time > this.wait_time_limit) {
                    // What is said in answer goes to the partner, also when it hasn't said a word yet.
                    agent.last_sender = convo_partner;
                    runDetached(
                        agent.handleMessage('system', `${convo_partner} hasn't responded in ${this.wait_time_limit/1000} seconds, respond with a message to them or your own action.`),
                        `Failed to prompt for stalled conversation with ${convo_partner}`
                    );
                    wait_time = 0;
                    this.wait_time_limit*=2;
                }
            }
            else if (!this.awaiting_response){
                this.wait_time_limit = WAIT_TIME_START;
                wait_time = 0;
            }

            if (!this.otherAgentInGame(convo_partner) && !this.connection_timeout) {
                this.connection_timeout = setTimeout(() => {
                    if (this.otherAgentInGame(convo_partner)){
                        this._clearMonitorTimeouts();
                        return;
                    }
                    if (!selfPrompterOf(agent).isPaused()) {
                        this.endConversation(convo_partner);
                        runDetached(
                            agent.handleMessage('system', `${convo_partner} disconnected, conversation has ended.`),
                            `Failed to report disconnected conversation partner ${convo_partner}`
                        );
                    }
                    else {
                        this.endConversation(convo_partner);
                    }
                }, 10000);
            }
        }, 1000);
    }

    _stopMonitor() {
        clearInterval(this.connection_monitor);
        this.connection_monitor = null;
        this._clearMonitorTimeouts();
    }

    _clearMonitorTimeouts() {
        this.awaiting_response = false;
        clearTimeout(this.connection_timeout);
        this.connection_timeout = null;
    }

    async startConversation(send_to, message) {
        const convo = this._getConvo(send_to);
        convo.reset();
        const generation = convo.responseGeneration;

        if (selfPrompterOf(agent).isActive()) {
            await selfPrompterOf(agent).pause();
        }
        if (convo.responseGeneration !== generation || convo.active)
            return;
        convo.active = true;
        this.activeConversation = convo;
        this._startMonitor();
        this.sendToBot(send_to, message, true, false);
    }

    startConversationFromOtherBot(name) {
        const convo = this._getConvo(name);
        convo.active = true;
        this.activeConversation = convo;
        this._startMonitor();
    }

    sendToBot(send_to, message, start=false, open_chat=true) {
        if (!this.isOtherAgent(send_to)) {
            console.warn(`${agent.name} tried to send bot message to non-bot ${send_to}`);
            return;
        }
        const convo = this._getConvo(send_to);

        if (settings.chat_bot_messages && open_chat)
            runDetached(agent.openChat(`(To ${send_to}) ${message}`), `Failed to mirror message to ${send_to}`);

        if (convo.ignore_until_start)
            return;
        convo.active = true;

        const end = endsConversationWith(send_to, message);
        // The other bot may have given this one up while it was away, so the first word after that starts anew.
        const json = {
            'message': message,
            start: start || convo.resumed,
            end,
        };
        convo.resumed = false;

        this.awaiting_response = !end;
        sendBotChatToServer(send_to, json);
        // The other bot takes the conversation for over once it reads this, so it is over here too.
        if (end) this.endConversation(send_to);
    }

    /** Tells a bot that the conversation with it is over, after some last words if there are any. */
    _sendEnding(send_to, words='') {
        sendBotChatToServer(send_to, {
            message: `${words} !endConversation("${send_to}")`.trim(),
            start: false,
            end: true,
        });
    }

    /**
     * Ends the conversation with a bot and tells it so.
     * @returns {boolean} false when there was none to end.
     */
    leaveConversation(name) {
        if (!this.inConversation(name)) return false;
        this._sendEnding(name);
        this.endConversation(name);
        return true;
    }

    /** True when a conversation with this bot has ended, from either side, and none has started since. */
    hasEnded(name) {
        return !!this.convos[name]?.ignore_until_start;
    }

    /**
     * The other bot ended the conversation. It is over here at once, busy or not, and the last words go into
     * history without a model being asked: an answer to a goodbye would only bring another.
     */
    _receiveEnding(sender, received) {
        const convo = this._getConvo(sender);
        convo.queue({ ...received, message: received.message.replace(END_COMMAND, '').trim() });
        const words = compileInMessages(convo).message.trim();
        const note = words ? `Conversation with ${sender} ended with message: "${_tagMessage(words)}"` : `${sender} ended the conversation.`;
        runDetached(_recordNote(note), `Failed to record the end of the conversation with ${sender}`);
        this.endConversation(sender);
    }

    async receiveFromBot(sender, received) {
        const convo = this._getConvo(sender);

        if (convo.ignore_until_start && !received.start)
            return;

        if (received.end) {
            this._receiveEnding(sender, received);
            return;
        }

        // check if any convo is active besides the sender
        if (this.inConversation() && !this.inConversation(sender)) {
            // Sent past sendToBot, which keeps silent to a bot turned away before and minds the conversation under way.
            this._sendEnding(sender, "I'm talking to someone else, try again later.");
            this.endConversation(sender);
            return;
        }

        if (received.start)
            convo.reset();
        // A message can also come from the middle of a conversation this bot knows nothing of, having restarted.
        if (received.start || this.activeConversation !== convo)
            this.startConversationFromOtherBot(sender);
        convo.resumed = !!received.resumed;

        this._clearMonitorTimeouts();
        convo.clearTimer();
        const generation = convo.responseGeneration;
        convo.queue(received);

        // responding to conversation takes priority over self prompting
        if (selfPrompterOf(agent).isActive()){
            await selfPrompterOf(agent).pause();
        }

        if (convo.responseGeneration !== generation)
            return;
        await _scheduleProcessInMessage(sender, received, convo, generation);
    }

    responseScheduledFor(sender) {
        if (!this.isOtherAgent(sender) || !this.inConversation(sender))
            return false;
        const convo = this._getConvo(sender);
        return !!convo.inMessageTimer;
    }

    isOtherAgent(name) {
        return agent_names.some((n) => n === name);
    }

    otherAgentInGame(name) {
        return agents_in_game.some((n) => n === name);
    }

    updateAgents(agents) {
        agent_names = agents.map(a => a.name);
        agents_in_game = agents.filter(a => a.in_game).map(a => a.name);
    }

    getInGameAgents() {
        return agents_in_game;
    }

    inConversation(other_agent=null) {
        if (other_agent)
            return this.convos[other_agent]?.active;
        return Object.values(this.convos).some(c => c.active);
    }

    endConversation(sender) {
        const convo = this.convos[sender];
        if (!convo)
            return;

        convo.end();
        if (this.activeConversation?.name === sender) {
            this._stopMonitor();
            this.activeConversation = null;
            if (selfPrompterOf(agent).isPaused() && !this.inConversation()) {
                runDetached(_resumeSelfPrompter(), 'Failed to resume self-prompting after conversation end');
            }
        }
    }

    endAllConversations() {
        for (const sender in this.convos) {
            if (!this.leaveConversation(sender))
                this.endConversation(sender);
        }
        if (selfPrompterOf(agent).isPaused()) {
            runDetached(_resumeSelfPrompter(), 'Failed to resume self-prompting after ending conversations');
        }
    }

    forceEndCurrentConversation() {
        if (this.activeConversation)
            this.leaveConversation(this.activeConversation.name);
    }
}

const convoManager = new ConversationManager();
export default convoManager;

/*
This function controls conversation flow by deciding when the bot responds.
The logic is as follows:
- If neither bot is busy, respond quickly with a small delay.
- If only the other bot is busy, respond with a long delay to allow it to finish short actions (ex check inventory)
- If I'm busy but other bot isn't, let LLM decide whether to respond
- If both bots are busy, don't respond until someone is done, excluding a few actions that allow fast responses
- New messages received during the delay will reset the delay following this logic, and be queued to respond in bulk
*/
const talkOverActions = ['stay', 'followPlayer', 'mode:']; // all mode actions
const fastDelay = 200;
const longDelay = 5000;
async function _scheduleProcessInMessage(sender, received, convo, generation) {
    let otherAgentBusy = containsCommand(received.message, agent);

    const scheduleResponse = (delay) => {
        if (convo.responseGeneration !== generation || convo.ignore_until_start)
            return;
        convo.inMessageTimer = setTimeout(() => {
            if (convo.responseGeneration === generation)
                _processInMessageQueue(sender);
        }, delay);
    };

    if (!agent.isIdle() && otherAgentBusy) {
        // both are busy
        let canTalkOver = talkOverActions.some(a => agent.actions.currentActionLabel.includes(a));
        if (canTalkOver)
            scheduleResponse(fastDelay);
        // otherwise don't respond
    }
    else if (otherAgentBusy)
        // other bot is busy but I'm not
        scheduleResponse(longDelay);
    else if (!agent.isIdle()) {
        // I'm busy but other bot isn't
        let canTalkOver = talkOverActions.some(a => agent.actions.currentActionLabel.includes(a));
        if (canTalkOver) {
            scheduleResponse(fastDelay);
        }
        else {
            // Nobody waits for this answer, so a request that fails (the usage budget is reached) is a "no" here.
            let shouldRespond = await agent.prompter.promptShouldRespondToBot(received.message)
                .catch(error => { console.warn(`${agent.name} could not be asked whether to answer ${sender}:`, error.message); return false; });
            console.log(`${agent.name} decided to ${shouldRespond?'respond':'not respond'} to ${sender}`);
            if (shouldRespond)
                scheduleResponse(fastDelay);
        }
    }
    else {
        // neither are busy
        scheduleResponse(fastDelay);
    }
}

function _processInMessageQueue(name) {
    const convo = convoManager._getConvo(name);
    convo.inMessageTimer = null;
    if (convo.ignore_until_start || convo.in_queue.length === 0)
        return;
    _handleFullInMessage(name, compileInMessages(convo));
}

export function compileInMessages(convo) {
    let pack = {};
    const messages = [];
    while (convo.in_queue.length > 0) {
        pack = convo.in_queue.shift();
        messages.push(pack.message);
    }
    pack.message = messages.join('\n');
    return pack;
}

function _handleFullInMessage(sender, received) {
    console.log(`${agent.name} responding to "${received.message}" from ${sender}`);

    const convo = convoManager._getConvo(sender);
    convo.active = true;

    const message = _tagMessage(received.message);
    if (received.start)
        agent.shut_up = false;
    convo.inMessageTimer = null;
    runDetached(agent.handleMessage(sender, message), `Failed to handle queued conversation message from ${sender}`);
}

function _tagMessage(message) {
    return "(FROM OTHER BOT)"+message;
}

/** Puts an event into the bot's history, and into its Brain's when it has one, without asking a model about it. */
async function _recordNote(note) {
    if (agent.agentSystem) return await agent.agentSystem.recordWorldEvent(note);
    await agent.history.add('system', note);
    await agent.history.save();
}

async function _resumeSelfPrompter() {
    await new Promise(resolve => setTimeout(resolve, 5000));
    if (selfPrompterOf(agent).isPaused() && !convoManager.inConversation()) {
        selfPrompterOf(agent).start();
    }
}
