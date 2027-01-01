import { randomUUID } from 'node:crypto';
import { BrainAgent, brainTools } from './brain.js';
import { validateArguments } from './structured.js';
import { RPAgent } from './rp.js';
import { TaskAgent } from './task.js';
import { Deaths, deathNews } from './deaths.js';
import { MessageQueue } from '../message_queue.js';
import settings from '../settings.js';
import { getToolDefinitions } from '../commands/tool_registry.js';
import { carryOut } from '../commands/tool_call.js';
import { asToolResult, toolResultText } from '../tool_result.js';
import { Facts } from '../../utils/facts.js';
import { responseProblem } from '../user_messages.js';
import { selfPrompterOf } from '../self_prompting/points.js';

/** How much two texts have the same words, from 0 to 1, in any language that writes spaces between them. */
const likeness = (a,b) => {
    const tokens=s=>new Set(String(s).toLowerCase().split(/[^\p{L}\p{M}\p{N}_]+/u).filter(w=>w.length>2));
    const x=tokens(a),y=tokens(b);
    return x.size&&y.size?[...x].filter(w=>y.has(w)).length/Math.max(x.size,y.size):Number(a===b);
};
const near = (a,b) => likeness(a,b)>=0.8;
/** From here on, a job given while another is under way is that one, told again or with more to it. */
const SAME_JOB=0.5;
/** How what the Brain is told unasked begins. */
const SUPERVISION='[Supervision event]';
// How long after a failed request the Brain is told again what it could not be told, doubled each time, and how often.
const TELL_AGAIN_MS=30000;
const TOLD_AGAIN=4;
// What the agent system tells of its work (`events`, src/utils/facts.js), each where it happens, for whoever listens:
// `directive` ({ previous, current, last }) whenever the directive being worked on changes; `interrupt` ({ what }) when
// work is stopped from outside the Brain; `brain_tool` ({ call, result, status }) when a Brain tool's result goes back to
// the Brain, with how it went (src/agent/tool_result.js); `goal` ({ op, name, target, error }) from the goals; and
// `tool_end` ({ call, result }) from the Task, when a tool's result goes into its conversation.
export class AgentSystem {
    constructor(agent,{now=Date.now}={}) {
        this.events=new Facts();
        this.agent=agent;this.now=now;this.queue=new MessageQueue();this.brain=new BrainAgent(agent,this.queue,{events:this.events});
        this.rp=new RPAgent(agent);this.task=new TaskAgent(agent,this.queue,{events:this.events});agent.taskAgent=this.task;
        this.pending=Promise.resolve();this.activeTask=null;this.generation=0;this.currentDirective=null;this.lastDirective=null;
        this.missed=null; // an event the Brain could not be told, since its request failed: { source, message, at, times }
        this.ready=false;this.lastCheck=now();this.retasks=0;this.lastFingerprint='';this.lastSaid=null;
        // Whether a player stopped the work: a death does not bring it up again until someone asks for something.
        this.held=false;
        this.deaths=new Deaths(what=>this.wakeAfterDeath(what),{now});
    }
    cancelTask() {
        // What was stopped: the directive, or the conversation the Task was having.
        const what=this.currentDirective?.objective??(this.task?.is_running?'conversation':null);
        if(what) this.events.tell('interrupt',{what});
        this.generation++;this.task.cancelTask();this.queue.clear();clearTimeout(this.wakeTimer);this.wakeTimer=null;
        this.agent.prompter?.cancelPending?.();this.pendingWake=this.missed=null;
        if(this.currentDirective) this.lastDirective={...this.currentDirective,outcome:'stopped'};
        this.setDirective(null);
    }
    /** A player has stopped the work: it ends, and stays stopped until someone asks for something. */
    hold() {this.cancelTask();this.held=true;this.deaths.forget();}
    /** The bot has died: its job ends, and is kept for when the bot is back. */
    died() {
        const cut=this.currentDirective;
        this.cancelTask();
        if(cut) this.lastDirective.outcome='died';
        this.deaths.died(cut);
    }
    respawned() {this.deaths.respawned();}
    /** Asks the Brain what comes next, now that the bot is back. A job begun meanwhile goes on undisturbed. */
    wakeAfterDeath(what) {
        if(!this.held&&!this.currentDirective) this.wake(what.cut?.source??'system',deathNews(what));
    }
    // The directive being worked on. Every change goes through here, so the change is told.
    setDirective(next) {
        const previous=this.currentDirective??null;
        this.currentDirective=next??null;
        if(previous?.id!==this.currentDirective?.id) this.events.tell('directive',{previous,current:this.currentDirective,last:this.lastDirective});
    }
    /** Hands the Brain the result of one of its tools. The words alone don't say how it went, so whoever listens is told. */
    toolResult(call,result,status='ok') {this.brain.recordToolResult(call,result);this.events.tell('brain_tool',{call,result:String(result),status});}
    /** Halts the bot, and drops the action it would take up again by itself when idle, such as an endless follow. */
    async halt() {
        this.agent.actions?.cancelResume?.();
        await this.agent.actions?.stop();
    }
    /** Whether a message says stop and nothing else, with or without the bot's name before it. */
    isPlainStop(message) {
        const addressed=message.trim().replace(new RegExp(`^${String(this.agent.name).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}[, ]+`,'i'),'');
        return /^(?:stop|cancel|stop it|cancel that|stop now)[.!\s]*$/i.test(addressed);
    }
    /** A player's stop: ends the work in hand, what waits behind it and a goal the bot prompts itself with. */
    async stopEverything(source) {
        this.hold();
        const goal=selfPrompterOf(this.agent);
        // Not waited for: the goal's loop ends once the turn it is in has seen that it is cancelled.
        if(!goal.isStopped()) goal.stop(false).catch(error=>console.warn('Goal stop:',error.message));
        // Saved at once: the last save, as the message came in, has the work and the goal still on, and a bot that
        // crashed before the next one would take them up again.
        try {await this.agent.history?.save?.();} catch(error) {console.warn('Stop not saved:',error.message);}
        await this.halt();
        await this.say(source,'Stopped.');
        return true;
    }
    async recordWorldEvent(note) {
        if (this.agent.prompter.use_brain) this.brain.recordNote(note);
        await this.agent.history.add('system', note);
        await this.agent.history.save();
    }
    handleMessage(source,message,shouldInterrupt=()=>false,maxResponses=settings.agent_max_steps??50,onResult=null) {
        if(maxResponses<=0) return Promise.resolve(false);
        if(this.isPlainStop(message)) return this.stopEverything(source);
        const generation=this.generation;
        const interrupted=()=>generation!==this.generation||shouldInterrupt();
        const operation=this.pending.then(async()=>{
            if(interrupted()) return false;
            const supervision = message.startsWith(SUPERVISION);
            if (!supervision) {
                this.retasks = 0;
                // A reply to an earlier request must not silence the current one.
                if (this.lastSaid?.source === source) this.lastSaid = null;
            }
            if(this.agent.decisions?.enabled && !['system',this.agent.name,'ADMIN'].includes(source) && !supervision) {
                const triage=await this.agent.decisions.triage(source,message);
                if(interrupted()) return false;
                const named=message.toLowerCase().includes(String(this.agent.name).toLowerCase());
                if(!named&&triage?.addressed<=1-this.agent.decisions.config.min_probability) return false;
                if(triage?.intent==='stop'&&triage.addressed>=this.agent.decisions.config.min_probability) return await this.stopEverything(source);
            }
            // Someone asks the bot for something, which ends a stop. Words meant for another do not get here.
            if(!supervision&&source!=='system') this.held=false;
            if(!this.agent.prompter.use_brain) {
                const runner=new TaskAgent(this.agent,undefined,{events:this.events});
                this.task=runner;this.agent.taskAgent=runner;runner.source=source;
                let result;
                try {
                    result=await runner.runLoop(this.agent.history.getHistory(),null,true,interrupted,
                        Math.min(maxResponses,settings.agent_max_steps??50));
                } catch(error) {
                    if(!interrupted()) {
                        console.warn('Native conversation failed:',error.stack||error);
                        await this.reportProblem(source,error);
                    }
                    if(typeof onResult==='function') onResult({stalled:false,usedTool:false,progressed:false,failed:true,cancelled:Boolean(interrupted()),error:error?.message||String(error)});
                    return false;
                }
                if(!result.work_done&&result.chat_response&&!interrupted()&&!(result.stalled&&source==='system')) await this.say(source,result.chat_response);
                await this.agent.history.save();
                if(typeof onResult==='function') onResult(result);
                return result.usedTool;
            }
            try {
                const used=await this.assess(source,message,interrupted);
                this.missed=null;
                if(typeof onResult==='function') onResult({stalled:false,usedTool:Boolean(used),progressed:Boolean(used),brain:true});
                return used;
            }
            catch(error) {
                if(!interrupted()) {
                    console.warn('Brain request failed:',error.stack||error);
                    // A timed check is left out: the next one asks again anyway.
                    const event=supervision&&!message.startsWith(`${SUPERVISION} Periodic status:`);
                    if(event) this.missed={source,message:this.missed?.message??message.slice(SUPERVISION.length).trim(),at:this.now(),times:(this.missed?.times??0)+1};
                    // The player hears of an event that failed the first time only: what follows is the bot's own trying.
                    if(!event||this.missed.times===1) await this.reportProblem(source,error);
                }
                if(typeof onResult==='function') onResult({stalled:false,usedTool:false,progressed:false,failed:true,cancelled:Boolean(interrupted()),brain:true,error:error?.message||String(error)});
                return false;
            }
        });
        this.pending=operation.catch(()=>{});
        return operation;
    }
    async assess(source,message,interrupted=()=>false,attempt=0,steps=0) {
        const decision=await this.brain.processRequest(source,message);
        // A reply that is not used stays in the conversation, and a provider refuses one with a call that has no result.
        if(interrupted()) for(const call of decision?.operations??[]) this.toolResult(call,'Cancelled before execution.','cancelled');
        if(interrupted()||!decision) return false;
        if(decision.operations) {
            let errorText='',terminal=false,turnedDown=false;
            for(const call of decision.operations) {
                if(interrupted()) {this.toolResult(call,'Cancelled before execution.','cancelled');continue;}
                if(errorText) {this.toolResult(call,'NOT executed: an earlier supervision tool failed. Reassess its error first.','blocked');continue;}
                let result,status='ok',made=false;
                try {
                    result=await carryOut(this.agent,call,{by:'brain',stopped:()=>Boolean(interrupted()),perform:call=>{made=true;return this.apply(call,source,interrupted);}});
                    if(typeof result==='object'&&result) {status=asToolResult(result).status;result=toolResultText(result);}
                    else if(result===false) status='cancelled'; // stopped on the way to a new job
                    // stopTask alone does not end the turn: a Brain that stops the work and then waits to be told it
                    // stopped has not yet given the job that takes its place.
                    // A call that was turned down does not end it either, whatever else the reply held: the Brain has yet
                    // to read why.
                    if(!made) turnedDown=true;
                    else if(['directTask','injectNote','say','wait'].includes(call.name)) terminal=true;
                } catch(error) {result=`Error: ${error.message}`;errorText=result;status='failed';}
                this.toolResult(call,result,status);
            }
            await this.agent.history?.save();
            if(errorText&&!this.currentDirective&&!interrupted()) {
                if(attempt<2) return await this.assess(source,`Correct the reported supervision-tool errors or explain the blocker: ${errorText}`,interrupted,attempt+1,steps+1);
                console.warn('Brain could not proceed:',errorText);
                await this.say(source,"I couldn't work out how to do that. Could you give me a smaller next step?");
            }
            if(!errorText&&(!terminal||turnedDown)&&!interrupted()) {
                if(steps+1<(settings.agent_max_steps??50))
                    return await this.assess(source,'Continue from these supervision-tool results. Assign concrete work, answer the player, or wait if no work remains.',interrupted,attempt,steps+1);
                await this.say(source,"I'm having trouble finishing this. Could you give me a smaller next step?");
            }
            return Boolean(this.currentDirective);
        }
        if(decision.route==='rp') {await this.reply(source,message,decision,interrupted);return false;}
        if(decision.route==='task') {
            await this.reply(source,message,decision,interrupted);
            return await this.startDirective({objective:decision.task_description,briefing:decision.task_system_prompt,
                replace:{cancel_and_start:true,inject:false}[decision.task_action]},source,interrupted);
        }
        throw new Error(`Unknown Brain route: ${decision.route}`);
    }
    async apply(call,source,interrupted=()=>false) {
        const a=call.arguments||{};
        const definition=brainTools.find(t=>t.function.name===call.name);
        if(!definition) throw new Error(`Unknown Brain tool '${call.name}'`);
        validateArguments(definition,a);
        if(['addGoal','completeGoal','removeGoal'].includes(call.name)) return this.brain.applyGoalCall(call);
        if(call.name==='say') {
            if(typeof a.message!=='string') throw new Error('say requires message');
            await this.say(source,a.message,true);return 'Message delivered.';
        }
        if(call.name==='wait') return 'Waiting for relevant events.';
        if(call.name==='stopTask') {
            this.task.cancelTask();
            // Notes still queued were for this task. The next one starts without them.
            this.queue.clear();
            await this.halt();
            if(this.currentDirective) this.lastDirective={...this.currentDirective,outcome:'stopped'};
            this.setDirective(null);
            return 'Task stopped.';
        }
        if(call.name==='injectNote') {
            if(typeof a.note!=='string') throw new Error('injectNote requires a note');
            // A job that has ended reads no more, also while what follows from its end is still being seen to.
            if(!this.currentDirective&&this.lastDirective?.outcome!=='stopped'&&this.lastDirective)
                return await this.startDirective({...this.lastDirective,objective:this.lastDirective.objective,briefing:a.note},source,interrupted);
            if(!this.currentDirective) return 'No job is under way, so nobody read the note. Give the job with directTask if there is one to do.';
            this.queue.enqueue({source,message:a.note,type:'context'});return 'Context queued without replacing work.';
        }
        if(call.name==='directTask') return await this.startDirective(a,source,interrupted);
        throw new Error(`Unknown Brain tool '${call.name}'`);
    }
    async startDirective(args,source,interrupted=()=>false) {
        if(typeof args.objective!=='string'||!args.objective.trim()) throw new Error('directTask requires an objective');
        if(args.tools!==undefined) {
            const available=new Set(getToolDefinitions(this.agent).map(t=>t.function.name));
            if(!Array.isArray(args.tools)||args.tools.some(name=>typeof name!=='string'||!available.has(name)))
                throw new Error(`Tool grants require exact available names. Available: ${[...available].join(', ')}`);
        }
        const under=this.activeTask&&!this.task.cancelJob?this.currentDirective:null;
        // More about the job under way is context, not a fresh task. A different one is meant to be done, unless it says otherwise.
        if(under&&!args.replace&&(args.replace===false||likeness(under.objective,args.objective)>=SAME_JOB)) {
            this.queue.enqueue({source,message:[args.objective,args.briefing,args.constraints].filter(Boolean).join('\n'),type:'context'});
            return 'Updated the active task without restarting it. With replace=true this is a new task in its place.';
        }
        if(this.activeTask&&!this.currentDirective) await this.activeTask;
        if(this.activeTask) {this.task.cancelTask();await this.halt();await this.activeTask;this.queue.clear();}
        if(interrupted()) return false;
        const fingerprint=this.fingerprint();
        if(this.lastDirective&&near(this.lastDirective.objective,args.objective)&&fingerprint===this.lastFingerprint) this.retasks++;
        else this.retasks=0;
        this.lastFingerprint=fingerprint;
        if(this.retasks>=3) {
            await this.say(source,'I have paused repeated attempts without progress. I need a different approach.');
            return 'Repeated unchanged task refused. Change approach or ask the player.';
        }
        // Validate selected endpoints before handing the task off.
        this.agent.prompter.selectTaskModel?.(args.model||this.agent.prompter.model_selection?.default_task_model);
        const directive={id:randomUUID(),objective:args.objective,briefing:args.briefing||'',constraints:args.constraints||'',
            tools:args.tools,model:args.model||(this.agent.prompter.model_selection?.enabled?this.agent.prompter.model_selection.default_task_model:undefined),source,startedAt:this.now()};
        this.setDirective(directive);this.lastCheck=this.now();
        const generation=this.generation;
        this.task.source=source;
        const active=this.task.performTask(directive.objective,[directive.briefing,directive.constraints].filter(Boolean).join('\n'),directive)
            .then(async result=>{
                if(generation!==this.generation||this.task.cancelJob||this.currentDirective?.id!==directive.id) return;
                const unread=this.takeUnread();
                this.lastDirective={...directive,outcome:result.work_done?'done':result.blocked?'blocked':'paused',result};
                this.setDirective(null);this.brain.recordTaskOutcome(result);
                if(this.agent.decisions?.enabled&&result.work_done) {
                    const goals=this.brain.goals.active().filter(g=>!g.target);
                    const completed=await this.agent.decisions.checkGoals(goals,{results:this.task.lastResults,inventory:this.fingerprint()});
                    if(generation===this.generation) for(const id of completed) this.brain.goals.complete(id,this.agent.bot);
                }
                if(generation!==this.generation||this.task.cancelJob) return;
                if(!result.work_done&&result.chat_response) await this.say(source,result.chat_response);
                if(this.ready) this.wake(source,`Task ${this.lastDirective.outcome}: ${JSON.stringify(result)}\nRecent tools: ${JSON.stringify(this.task.lastResults)}${unread}`);
            }).catch(async error=>{
                if(generation!==this.generation||this.task.cancelJob) return;
                this.lastDirective={...directive,outcome:'blocked',error:error.message};this.setDirective(null);
                console.warn('Task failed:',error.stack||error);
                const unread=this.takeUnread();
                await this.reportProblem(source,error);
                if(this.ready) this.wake(source,`Task error: ${error.message}${unread}`);
            }).finally(async()=>{
                if(this.activeTask===active) this.activeTask=null;
                await this.agent.history?.save();
            })
            // Only a task that replaces this one waits for its end, so what fails there (the save, the reply) is logged.
            .catch(error=>console.error('Failed to finish up after the task:',error?.message??error));
        this.activeTask=active;
        return under&&args.replace===undefined?`Task assigned. It replaces the one that was under way: ${under.objective}`:'Task assigned.';
    }
    /** What the Brain sent to a job and the job had not read when it ended, in words for the Brain. The next job doesn't get it. */
    takeUnread() {
        const notes=this.queue.drain().map(item=>item.message);
        return notes.length?`\nThe task ended before it read this from you: ${notes.join('\n')}`:'';
    }
    wake(source,message) {
        if(!this.ready||!this.agent.prompter.use_brain) return;
        // Coalesce event bursts; the latest status is read when the wake actually runs.
        this.pendingWake={source,message};
        if(this.wakeTimer) return;
        this.wakeTimer=setTimeout(()=>{this.wakeTimer=null;this.flushWake().catch(error=>console.warn('Brain wake:',error.message));},250);
        this.wakeTimer.unref?.();
    }
    async flushWake() {
        const event=this.pendingWake;this.pendingWake=null;
        if(!event||!this.ready) return;
        const generation=this.generation;
        if(event.message.startsWith('Periodic status:')&&this.agent.decisions?.enabled&&this.currentDirective) {
            const status=await this.agent.decisions.taskStatus(this.currentDirective.objective,this.task.lastResults);
            if(generation!==this.generation) return;
            if(status==='continue'&&(this.gatedChecks||0)<3) {this.gatedChecks=(this.gatedChecks||0)+1;return;}
            this.gatedChecks=0;
        }
        await this.handleMessage(event.source,`${SUPERVISION} ${event.message}`,()=>false,1);
    }
    tick() {
        this.tellAgain();
        if(!this.ready||!this.agent.prompter.use_brain||!this.currentDirective) return;
        const seconds=this.agent.prompter.profile?.brain_check_in_seconds??settings.brain_check_in_seconds??60;
        if(seconds<=0||this.now()-this.lastCheck<seconds*1000) return;
        this.lastCheck=this.now();
        this.wake(this.currentDirective.source,`Periodic status: ${this.agent.actions.currentActionLabel||'awaiting Task response'}. ${this.agent.actions.progress?.message||''}`);
    }
    /** Tells the Brain again, after a while, of an event it could not be told: nothing else would wake it. */
    tellAgain() {
        const {missed}=this;
        if(!missed||missed.times>TOLD_AGAIN||this.wakeTimer||this.agent.prompting||this.now()-missed.at<TELL_AGAIN_MS*2**(missed.times-1)) return;
        missed.at=Infinity; // until it is known how this one went
        this.wake(missed.source,`The request that told you this failed, so here it is again. ${missed.message}`);
    }
    async reply(source,message,decision,interrupted) {
        const reply=decision.reply||await this.rp.respond(source,message,decision);
        if(reply&&!interrupted()) {await this.say(source,reply);await this.agent.history.save();}
    }
    async say(source,text,transform=false) {
        if(!text?.trim()) return;
        const generation=this.generation;
        if(this.lastSaid?.source===source&&this.lastSaid.text===text&&this.now()-this.lastSaid.at<10000) return;
        if(transform&&this.agent.prompter.profile?.use_rp_agent!==false) text=await this.rp.transform(text,source);
        if(generation!==this.generation) return;
        this.lastSaid={source,text,at:this.now()};
        try {await this.agent.history?.add(this.agent.name,text);} catch(error) {console.warn('Reply history:',error.message);}
        await this.agent.routeResponse(source,text);
    }
    /**
     * Says that a request failed. Another bot is not told: it would answer, and two bots whose requests fail would tell
     * each other so without end. It is said in open chat instead, for people to see, and the other bot asks again
     * once it has waited long enough.
     */
    async reportProblem(source,error) {
        const text=responseProblem(error);
        if(this.agent.botListening?.(source)) await this.agent.openChat(text);
        else await this.say(source,text);
    }
    fingerprint() {return JSON.stringify(this.agent.bot?.inventory?.items()?.map(i=>[i.name,i.count])||[]);}
    snapshot() {return {version:1,goals:this.brain.goals.toJSON(),notes:this.rp.playerNotes,locations:this.agent.memory_bank?.getJson?.(),
        directive:this.currentDirective,lastDirective:this.lastDirective,held:this.held,scope:this.scope()};}
    scope() {return `${settings.host}:${settings.port}/${settings.world_id||this.agent.bot?.worldIdentity||'unknown'}/${this.agent.bot?.game?.dimension||'unknown'}`;}
    restore(state, turns = []) {
        if (state?.version === 1) this.saved = state;
        if (this.agent.prompter.use_brain && turns.length) {
            this.brain.message_history.push(...turns, {
                role: 'system',
                content: 'The preceding conversation is from before the restart. Use it for context. Reassess any prior work against the current world and the latest request before taking action.'
            });
        }
    }
    onSpawn() {
        this.ready=true;
        if(this.saved) {
            this.brain.goals.restore(this.saved.goals);
            this.held=this.saved.held===true;
            this.rp.playerNotes=Object.assign(Object.create(null),this.saved.notes||{});
            if(this.saved.scope===this.scope()&&this.saved.locations) this.agent.memory_bank?.loadJson?.(this.saved.locations);
            if(this.saved.scope===this.scope()&&this.saved.directive) {
                this.lastDirective={...this.saved.directive,outcome:'paused'};
                this.wake(this.saved.directive.source,`Restarted. Reassess this saved objective against fresh world state before resuming: ${this.saved.directive.objective}`);
            }
            this.saved=null;
        }
    }
}
