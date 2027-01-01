import { carryOut } from '../commands/tool_call.js';
import { executeTool, getToolDefinitions, isToolAction } from '../commands/tool_registry.js';
import { toolCallMessage, supportsToolImages } from '../../models/_tool_request.js';
import settings from '../settings.js';
import { asToolResult, toolResult, toolResultText } from '../tool_result.js';
import { readByModel } from '../turn/result.js';
import { ToolNarrator } from '../narration.js';
import { parseObject, chatText, functionTool, validateArguments } from './structured.js';
import { playerNarration, problemMessage, stallMessage } from '../user_messages.js';

import { readFile } from 'node:fs/promises';
import { parseBuildingSnapshot, buildingSnapshotSummary } from '../building_inspections.js';
import { visionSettings } from '../vision/vision_settings.js';
import { ToolStallGuard } from './tool_stall_guard.js';
import { selfPrompterOf } from '../self_prompting/points.js';

const controls = [
    functionTool('taskDone','Declare the assigned objective complete, with factual evidence.',{summary:{type:'string'}},[]),
    functionTool('taskBlocked','Return control to the Brain with a specific blocker after reasonable recovery attempts.',{reason:{type:'string'}}),
    functionTool('requestTools','Request additional available tools for this directive.',{names:{type:'array',items:{type:'string'}},reason:{type:'string'}},['names']),
];

// Walks to one place: what the same reply asks for after one was meant to be done there. A bed is slept in, so what
// comes after goToBed is not for beside it.
const GOES_THERE=/^(?:goTo(?!Bed)|walkTo)/;
// Actions that are the same wherever the bot stands, and those that are walks themselves.
const ANYWHERE=/^(?:stop|stfu|restart|clearChat|setMode|goal|endGoal|startConversation|endConversation|equip|consume|goTo\w+|walkTo\w+|moveAway|followPlayer|searchFor\w+)$/;
// Whether a call is of use only where the walk before it was to end. One with coordinates goes to a place of its own.
const forThatPlace=call=>!ANYWHERE.test(call.name)&&(call.arguments?.x??call.arguments?.x1)===undefined;

// A job that may look for a mob may hit it too: whoever lists the tools for a hunt often leaves that one out.
const granted=tools=>new Set(tools.includes('searchForEntity')?[...tools,'attack']:tools);
// The tools whose skill (library/skills.js) has another name, which is the one the skills' docs speak of.
const TOOL_OF_SKILL={attackNearest:'attack',attackEntity:'attack',collectBlock:'collectBlocks',goToPosition:'goToCoordinates',placeBlock:'placeBlockAt'};
const toolNamed=name=>{const bare=name.replace(/^(skills\.|!)/,'');return Object.hasOwn(TOOL_OF_SKILL,bare)?TOOL_OF_SKILL[bare]:bare;};

export class TaskAgent {
    // events: where the Task tells of each tool's result as the model gets it (`tool_end`), the agent system's (system.js)
    constructor(agent, messageQueue, {events=null}={}) {
        this.agent=agent;this.messageQueue=messageQueue;this.events=events;this.is_running=false;this.cancelJob=false;
        this.currentTaskDescription=null;this.currentStep=0;this.allowedTools=null;this.lastResults=[];
        this.pendingVisionRequest=null;
    }
    async performTask(description, systemPrompt='', directive={}) {
        if(this.is_running) throw new Error('A task is already running');
        this.is_running=true;this.cancelJob=false;this.currentTaskDescription=description;this.currentStep=0;
        this.allowedTools=Array.isArray(directive.tools)?granted(directive.tools):null;
        this.directive=directive;
        try {
            this.model=this.agent.prompter.selectTaskModel?.(directive.model||this.agent.prompter.model_selection?.default_task_model)
                ||this.agent.prompter.task_model||this.agent.prompter.chat_model;
            const template=this.agent.prompter.profile.task_agent||'';
            const {system:header,fresh}=template?await this.agent.prompter.layoutRequest(template,[]):{system:'',fresh:[]};
            this.fresh=fresh;
            const prompt=`${header}\n${systemPrompt}\nUse native tools. Call taskDone when the assigned objective is verified complete, or taskBlocked with a specific blocker.\nObjective: ${description}`;
            return await this.runLoop([{role:'user',content:description}],prompt,false);
        } finally {
            this.is_running=false;this.currentTaskDescription=null;this.currentStep=0;this.fresh=[];
        }
    }
    async runLoop(history,prompt=null,conversation=true,shouldInterrupt=()=>false,maxSteps=settings.agent_max_steps??50) {
        if(!Number.isSafeInteger(maxSteps)||maxSteps<1) throw new Error('agent_max_steps must be a positive integer');
        let usedTool=false,noTools=0;
        let executed=0;
        const callLimit=settings.agent_max_tool_calls??80;
        const batchLimit=settings.max_tool_calls_per_response??12;
        if(!Number.isSafeInteger(callLimit)||callLimit<1||!Number.isSafeInteger(batchLimit)||batchLimit<1) throw new Error('Tool call limits must be positive integers');
        const wasRunning=this.is_running;
        this.is_running=true;
        const stallGuard=new ToolStallGuard(this.agent,{isAction:name=>isToolAction(this.agent,name)});
        let attemptProgressed=false;
        let narrator;
        try {
            narrator=new ToolNarrator(this.agent,this.source);
            this.narrator=narrator;
            this.requestRole=conversation?'conversation':'task';
            for(let step=1;step<=maxSteps;step++) {
                this.currentStep=step;
                for(const item of this.messageQueue?.drain()||[]) {
                    if(item.type==='cancel') this.cancelTask();
                    else history.push({role:'user',content:`[Update from ${item.source}]: ${item.message}`});
                }
                if(this.cancelJob||shouldInterrupt()) break;
                const available=getToolDefinitions(this.agent);
                const definitions=available.filter(t=>!this.allowedTools||this.allowedTools.has(t.function.name)||!isToolAction(this.agent,t.function.name));
                if(!conversation) definitions.push(...controls);
                narrator.startThinking();
                const [text,calls,reasoning]=conversation
                    ?await this.agent.prompter.promptTools(history,definitions)
                    :await this.agent.prompter.requestTools(history,prompt,definitions,null,this.model||this.agent.prompter.task_model||this.agent.prompter.chat_model,'task',{fresh:this.fresh||[]});
                narrator.endThinking();
                if(this.cancelJob||shouldInterrupt()) break;
                history.push(toolCallMessage(text,calls,reasoning));
                const parsed=parseObject(text),visible=chatText(text);
                const recorded=[text,...calls.map(c=>`Tool call ${c.name}: ${JSON.stringify(c.arguments)}`)].filter(Boolean).join('\n');
                if(recorded) await this.agent.history?.add(this.agent.name,recorded);
                if(this.cancelJob||shouldInterrupt()) break;
                await narrator.assistant(visible,{hasCalls:calls.length>0,question:parsed?.input_from_user_needed===true});
                let handoff=null;
                let batchExecuted=0;
                let loopWarning=null,stalled=false,stallKind=null;
                let strandedBy=null; // the walk of this reply that did not get there
                for(const call of calls) {
                    if(this.cancelJob||shouldInterrupt()) break;
                    const control=!conversation&&controls.find(t=>t.function.name===call.name);
                    let result;
                    let held=false; // not carried out, since the walk before it did not get there
                    try {
                        if(executed>=callLimit||batchExecuted>=batchLimit) {
                            result=toolResult('blocked','This call was NOT executed because the tool-call budget was reached.','tool_budget');
                            history.push({role:'tool',name:call.name,tool_call_id:call.id,content:toolResultText(result)});
                            this.events?.tell('tool_end',{call,result});
                            continue;
                        }
                        if(control) validateArguments(control,call.arguments);
                        held=Boolean(strandedBy&&!control&&isToolAction(this.agent,call.name)&&forThatPlace(call));
                        if(!held) {executed++;batchExecuted++;}
                        if(held) {
                            result=toolResult('blocked',`This call was NOT executed: ${strandedBy} did not get there, so you are not where it was to be done. Make it again if it still makes sense from here.`,'not_there');
                        } else if(!conversation&&call.name==='taskDone') {
                            handoff={work_done:true,chat_response:call.arguments.summary||visible};
                            result=toolResult('ok','Task completion handed to Brain.');
                        } else if(!conversation&&call.name==='taskBlocked') {
                            if(typeof call.arguments.reason!=='string'||!call.arguments.reason.trim()) throw new Error('taskBlocked requires a reason');
                            handoff={work_done:false,chat_response:playerNarration(call.arguments.reason)||problemMessage(),blocked:true};
                            result=toolResult('blocked',call.arguments.reason);
                        } else if(!conversation&&call.name==='requestTools') {
                            if(!Array.isArray(call.arguments.names)||call.arguments.names.some(n=>typeof n!=='string')) throw new Error('requestTools needs a string array');
                            const allowed=new Set(available.map(t=>t.function.name));
                            const names=call.arguments.names,requested=new Set(names.map(toolNamed).filter(n=>allowed.has(n)));
                            for(const name of requested) this.allowedTools?.add(name);
                            result=toolResult('ok',`Available: ${[...requested].join(', ')||'none'}. Unavailable: ${names.filter(n=>!allowed.has(toolNamed(n))).join(', ')||'none'}.`);
                        } else {
                            if(!definitions.some(t=>t.function.name===call.name)) throw new Error(`Tool ${call.name} is not granted; use requestTools`);
                            const stopped=()=>Boolean(this.cancelJob||shouldInterrupt());
                            result=asToolResult(await carryOut(this.agent,call,{by:this.requestRole,stopped,perform:async call=>{
                                await narrator.beforeTool(call);
                                selfPrompterOf(this.agent).handleUserPromptedCmd(this.source==='system'||this.source===this.agent.name,isToolAction(this.agent,call.name));
                                console.log(`[TaskAgent] Calling tool ${call.name}`,call.arguments);
                                const answer=await executeTool(this.agent,call.name,call.arguments,{ownJob:true});
                                usedTool=true;
                                return answer;
                            }}));
                        }
                    } catch(error) {result=toolResult('failed',error.message,error.code||'error');}
                    if(this.cancelJob||shouldInterrupt()) break;
                    if(GOES_THERE.test(call.name)) strandedBy=['failed','blocked','cancelled'].includes(result.status)?call.name:null;
                    const currentModel = conversation ? this.agent.prompter.chat_model : (this.model || this.agent.prompter.task_model || this.agent.prompter.chat_model);
                    if (visionSettings(this.agent.prompter.profile, settings).nativeVision && result.attachments?.length && !supportsToolImages(currentModel)) {
                        const vision = this.agent.prompter.vision_model;
                        // The same vision model the legacy look commands use: vision_model,
                        // or the chat model when the profile names none.
                        if (vision?.sendVisionRequest) {
                            try {
                                const image = await readFile(result.attachments[0].path);
                                if(this.cancelJob||shouldInterrupt()) break;
                                const description = await this._requestVision(vision, [], 'Describe this first-person Minecraft screenshot accurately.', image);
                                result = {...result, text: `${result.text}\n[Screenshot described in text by the vision model]: ${description}`, attachments: []};
                            } catch (error) { result = {...result, text:`${result.text}\n[Vision fallback failed: ${error.message}]`, attachments: []}; }
                        } else result = {...result, text:`${result.text}\n[Image saved; this model has no configured native vision and no vision model can describe it.]`, attachments: []};
                    }
                    if(this.cancelJob||shouldInterrupt()) break;
                    const snapshot=visionSettings(this.agent.prompter.profile, settings).buildingTools && call.name === 'inspectBuilding' && result.status === 'ok' ? parseBuildingSnapshot(toolResultText(result), {summaries:true}) : null;
                    // A building inspection is a grid that is parsed again, here and at each later request (to
                    // shorten the older ones), so nothing is added under it: what the modules have to tell the
                    // model waits for the next result.
                    // The stall guard goes by the tool's own words: a note added once would make a repeat look new.
                    const ownContent=snapshot ? buildingSnapshotSummary(snapshot) : toolResultText(result);
                    if(!snapshot) result=readByModel(this.agent,result);
                    const content=toolResultText(result);
                    const recordedContent=snapshot ? ownContent : content;
                    if(!control&&!held) {
                        const verdict=stallGuard.record(call,result,ownContent);
                        if(verdict.progressed) {attemptProgressed=true;loopWarning=null;}
                        if(verdict.warning&&!loopWarning) loopWarning=verdict.warning;
                        if(verdict.stalled) {stalled=true;stallKind=stallKind||verdict.stallKind;}
                    }
                    history.push({role:'tool',name:call.name,tool_call_id:call.id,content,
                        ...(visionSettings(this.agent.prompter.profile, settings).nativeVision && result.attachments?.length ? {attachments:result.attachments} : {})});
                    this.events?.tell('tool_end',{call,result});
                    await this.agent.history?.add('system',`${call.name}: ${recordedContent}`);
                    if(this.cancelJob||shouldInterrupt()) break;
                    this.lastResults.push({name:call.name,...result,...(snapshot ? {text:recordedContent} : {})});this.lastResults=this.lastResults.slice(-8);
                    if(!control&&!held) await narrator.afterTool(result,call);
                    if(handoff||stalled) break;
                }
                if(loopWarning&&!stalled&&!handoff) history.push({role:'user',content:loopWarning});
                await this.agent.history?.save();
                if(handoff) return {...handoff,steps:step,usedTool,progressed:attemptProgressed};
                if(stalled) return {chat_response:stallMessage(stallKind),steps:step,work_done:false,blocked:true,stalled:true,stallKind:stallKind||'stalled',progressed:attemptProgressed,usedTool};
                if(executed>=callLimit) return {chat_response:"I'm having trouble finishing this. Could you give me a smaller next step?",steps:step,work_done:false,usedTool,progressed:attemptProgressed};
                if(!calls.length) {
                    if(conversation) return {chat_response:visible,steps:step,work_done:true,usedTool,progressed:attemptProgressed};
                    if(parsed?.work_done===true) return {chat_response:visible,steps:step,work_done:true,usedTool,progressed:attemptProgressed};
                    noTools++;
                    if(this.agent.decisions?.enabled) {
                        const status=await this.agent.decisions.taskStatus(this.currentTaskDescription,this.lastResults);
                        if(status==='done') return {chat_response:visible,steps:step,work_done:true,usedTool,progressed:attemptProgressed};
                        if(status==='blocked') return {chat_response:visible||'Task blocked.',steps:step,work_done:false,blocked:true,usedTool,progressed:attemptProgressed};
                    }
                    if(noTools>=3) return {chat_response:"I'm not making progress with this approach. Could you give me a smaller next step?",steps:step,work_done:false,blocked:true,usedTool,progressed:attemptProgressed};
                    history.push({role:'user',content:'Continue the next concrete step with native tools, or call taskDone/taskBlocked with evidence.'});
                } else noTools=0;
            }
            return {chat_response:this.cancelJob||shouldInterrupt()?'':"I'm having trouble finishing this. Could you give me a smaller next step?",steps:this.currentStep,work_done:false,usedTool,progressed:attemptProgressed};
        } catch(error) {
            if(this.cancelJob||shouldInterrupt()) return {chat_response:'',steps:this.currentStep,work_done:false,usedTool,progressed:attemptProgressed};
            throw error;
        } finally {
            narrator?.close();this.narrator=null;this.requestRole=null;
            this.is_running=wasRunning;
        }
    }
    cancelTask() {
        this.cancelJob=true;this.narrator?.close();
        this.pendingVisionRequest?.cancel();
        if(this.requestRole) this.agent.prompter?.cancelPending?.(this.requestRole);
    }
    async _requestVision(vision, messages, systemMessage, imageBuffer) {
        const prompter = this.agent.prompter;
        if (prompter?.requestVision) return await prompter.requestVision(messages, systemMessage, imageBuffer, this.requestRole || 'task');
        const controller = new AbortController();
        let cancel;
        const cancelled = new Promise((_, reject) => { cancel = () => reject(new Error('Request cancelled')); });
        const request = Promise.resolve().then(() => vision.sendVisionRequest(messages, systemMessage, imageBuffer, controller.signal));
        request.catch(() => {});
        const entry = {cancel: () => { controller.abort(); cancel(); }};
        this.pendingVisionRequest = entry;
        try { return await Promise.race([request, cancelled]); }
        finally { if (this.pendingVisionRequest === entry) this.pendingVisionRequest = null; }
    }
    _parseResponse(text) {return parseObject(text);}
}
