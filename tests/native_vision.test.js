import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setSettings } from '../src/agent/settings.js';
import { executeTool, getToolDefinitions } from '../src/agent/commands/tool_registry.js';
import { sendToolRequest, toolCallMessage } from '../src/models/_tool_request.js';
import { TaskAgent } from '../src/agent/agents/task.js';
import { ActionManager } from '../src/agent/action_manager.js';
import { EventEmitter } from 'node:events';
import { createModel } from '../src/models/_model_map.js';
import { supportsToolImages } from '../src/models/_tool_request.js';

class QwenMock { static prefix = 'qwen'; }
const image = (file) => ({type:'image',mimeType:'image/jpeg',path:file});
const completion = (message) => ({choices:[{finish_reason:'stop',message}]});

test('model capability is explicit and provider-specific', () => {
    process.env.QWEN_API_KEY ??= 'test-key-not-used';
    const model = createModel({api:'qwen',model:'test',capabilities:{tool_image_input:true}});
    assert.equal(supportsToolImages(model),true);
    model.capabilities.tool_image_input=false;
    assert.equal(supportsToolImages(model),false);
    delete model.capabilities.tool_image_input;
    assert.equal(supportsToolImages(model),false);
    assert.equal(supportsToolImages({capabilities:{tool_image_input:true}}),false);
});

test('native vision inherits the global setting and profiles can override it', async () => {
    const agent = {prompter:{profile:{}}};
    const hasVision = () => getToolDefinitions(agent).some(t => t.function.name === 'observePosition');
    setSettings({allow_vision:true,native_vision:true});
    assert.equal(hasVision(),true);
    agent.prompter.profile.native_vision=false;
    assert.equal(hasVision(),false);
    await assert.rejects(executeTool(agent,'observePosition',{}),/not found or disabled/);
    setSettings({allow_vision:true,native_vision:false});
    agent.prompter.profile.native_vision=true;
    assert.equal(hasVision(),true);
    delete agent.prompter.profile.native_vision;
    assert.equal(hasVision(),false);
    setSettings({allow_vision:false,native_vision:true});
    agent.prompter.profile.native_vision=true;
    assert.equal(hasVision(),false);
});

test('Qwen serializes recent images in matching tool results and preserves reasoning', async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'vision-'));
    t.after(() => rm(dir,{recursive:true,force:true}));
    const a=path.join(dir,'a.jpg'), b=path.join(dir,'b.jpg');
    await writeFile(a,'first'); await writeFile(b,'second');
    const packs=[]; const provider=new QwenMock();
    provider.model_name='test'; provider.capabilities={tool_image_input:true};
    provider.openai={chat:{completions:{create:async pack=>{packs.push(pack); return completion({content:'',reasoning_content:'thinking',tool_calls:[{id:'a',function:{name:'observePosition',arguments:'{}'}},{id:'b',function:{name:'observePosition',arguments:'{}'}}]});}}}};
    const [text,calls]=await sendToolRequest(provider,[],'prompt');
    const history=[toolCallMessage(text,calls),{role:'tool',tool_call_id:'a',content:'first',attachments:[image(a)]}, {role:'tool',tool_call_id:'b',content:'second',attachments:[image(b)]}];
    await sendToolRequest(provider,history,'prompt',[],null,{maxContextImages:1});
    const sent=packs[1].messages;
    assert.equal(sent[1].reasoning_content,'thinking');
    assert.equal(sent[2].tool_call_id,'a'); assert.match(sent[2].content,/omitted/);
    assert.equal(sent[3].tool_call_id,'b'); assert.equal(sent[3].content[1].image_url.url,'data:image/jpeg;base64,c2Vjb25k');
    assert.equal(history[2].attachments[0].path,b);
    assert.ok(!JSON.stringify(history).includes('c2Vjb25k'));
    await rm(b); await sendToolRequest(provider,history,'prompt',[],null,{maxContextImages:2});
    assert.match(packs[2].messages[3].content,/unavailable/);
});

test('non-Qwen providers never receive native image attachments', async () => {
    let sent; const provider={model_name:'text',openai:{chat:{completions:{create:async p=>{sent=p;return completion({content:'ok'});}}}}};
    await sendToolRequest(provider,[{role:'tool',tool_call_id:'id',content:'saved',attachments:[image('missing')]}],'');
    assert.match(sent.messages[0].content,/no configured native/);
    assert.equal(sent.messages[0].attachments,undefined);
});

test('vision tool validation, camera errors and captured pose use the action manager', async () => {
    setSettings({allow_vision:true});
    let lookedAt;
    const bot={entity:{position:{x:1,y:64,z:2},height:1.6,yaw:0,pitch:0},players:{},look:async()=>{},lookAt:pos=>{lookedAt=pos;return Promise.resolve();}};
    const agent={bot,prompter:{profile:{native_vision:true}},vision_interpreter:{fp:'shots',camera:{width:800,height:512,capture:async()=> 'test'}},actions:{runAction:async (_label,fn)=>fn()}};
    assert.ok(getToolDefinitions(agent).some(t=>t.function.name==='observePosition'));
    await assert.rejects(executeTool(agent,'observePosition',{targetX:1}),/all three/);
    await assert.rejects(executeTool(agent,'observePosition',{yaw:0,pitch:2}),/Pitch/);
    await assert.rejects(executeTool(agent,'observePlayer',{playerName:'a',mode:'bad'}),/mode/);
    await assert.rejects(executeTool(agent,'observePlayer',{playerName:'a',mode:'at'}),/offline/);
    const result=await executeTool(agent,'observePosition',{});
    assert.equal(result.status,'ok'); assert.equal(result.attachments[0].path,path.join('shots','test.jpg'));
    assert.deepEqual(result.metadata.actualPosition,{x:1,y:64,z:2});
    await executeTool(agent,'observePosition',{targetX:4,targetY:65,targetZ:6});
    assert.deepEqual({x:lookedAt.x,y:lookedAt.y,z:lookedAt.z},{x:4,y:65,z:6});
    agent.vision_interpreter.camera=null;
    await assert.rejects(executeTool(agent,'observePosition',{}),/Camera unavailable/);
    agent.blocked_actions=['goToCoordinates'];
    assert.ok(!getToolDefinitions(agent).some(t=>t.function.name==='observeFrom'));
});

test('task loop retains only a file reference in short history and text in persistent history', async t => {
    setSettings({allow_vision:true,agent_max_steps:4});
    const dir=await mkdtemp(path.join(os.tmpdir(),'vision-loop-')); t.after(()=>rm(dir,{recursive:true,force:true}));
    await writeFile(path.join(dir,'test.jpg'),'picture');
    const bot={entity:{position:{x:1,y:64,z:2},height:1.6,yaw:0,pitch:0},players:{},look:async()=>{}};
    const saved=[], requests=[]; const model=new QwenMock(); model.capabilities={tool_image_input:true}; model.model_name='test';
    model.openai={chat:{completions:{create:async pack=>{requests.push(pack);return requests.length===1
        ? completion({content:'',tool_calls:[{id:'v',function:{name:'observePosition',arguments:'{}'}},{id:'s',function:{name:'stats',arguments:'{}'}}]})
        : completion({content:'seen'});}}}};
    const agent={name:'bot',bot,prompter:{profile:{native_vision:true},chat_model:model,promptTools:(h,defs)=>sendToolRequest(model,h,'prompt',defs)},
        history:{add:async(...v)=>saved.push(v),save:async()=>{}},vision_interpreter:{fp:dir,camera:{width:800,height:512,capture:async()=> 'test'}},
        actions:{runAction:async(_label,fn)=>fn()},self_prompter:{handleUserPromptedCmd:()=>{}},routeResponse:async()=>{}};
    // A second call verifies parallel tool-call associations even if stats fails on this mock bot.
    const result=await new TaskAgent(agent).runLoop([{role:'user',content:'look'}]);
    assert.equal(result.chat_response,'seen');
    const messages=requests[1].messages; const visual=messages.find(m=>m.tool_call_id==='v');
    assert.equal(visual.content[1].image_url.url,'data:image/jpeg;base64,cGljdHVyZQ==');
    assert.ok(messages.some(m=>m.tool_call_id==='s'));
    assert.ok(!JSON.stringify(saved).includes('cGljdHVyZQ=='));
});

test('camera failures and stop leave no successful image result', async () => {
    setSettings({allow_vision:true});
    const bot=new EventEmitter();
    Object.assign(bot,{entity:{position:{x:1,y:64,z:2},height:1.6,yaw:0,pitch:0},players:{}});
    const agent={bot,prompter:{profile:{native_vision:true}},clearBotLogs(){},requestInterrupt(){}};
    agent.actions=new ActionManager(agent);
    agent.vision_interpreter={fp:'shots',camera:{capture:async()=>{throw new Error('render failed');}}};
    const failed=await executeTool(agent,'observePosition',{});
    assert.equal(failed.status,'failed'); assert.match(failed.text,/render failed/); assert.equal(failed.attachments,undefined);
    agent.vision_interpreter.camera.capture=()=>new Promise(()=>{});
    const pending=executeTool(agent,'observePosition',{});
    await new Promise(resolve=>setTimeout(resolve,400));
    await agent.actions.stop();
    const stopped=await pending;
    assert.equal(stopped.status,'cancelled'); assert.equal(stopped.attachments,undefined);
});

test('observeFrom refuses an unloaded destination without taking a screenshot', async () => {
    setSettings({allow_vision:true});
    const bot=new EventEmitter(); Object.assign(bot,{entity:{position:{x:0,y:64,z:0}},blockAt:()=>null});
    const agent={bot,prompter:{profile:{native_vision:true}},clearBotLogs(){},requestInterrupt(){}};
    agent.actions=new ActionManager(agent);
    const result=await executeTool(agent,'observeFrom',{x:10,y:64,z:10});
    assert.equal(result.status,'failed'); assert.match(result.text,/not loaded/); assert.equal(result.attachments,undefined);
});

test('a text-only model receives a separate vision model description, not an image', async t => {
    setSettings({allow_vision:true,agent_max_steps:3});
    const dir=await mkdtemp(path.join(os.tmpdir(),'vision-fallback-')); t.after(()=>rm(dir,{recursive:true,force:true}));
    await writeFile(path.join(dir,'test.jpg'),'picture');
    const bot={entity:{position:{x:0,y:64,z:0},height:1.6,yaw:0,pitch:0},players:{}};
    let count=0, secondHistory;
    const prompter={profile:{native_vision:true,vision_model:{api:'qwen'}},chat_model:{},vision_model:{sendVisionRequest:async()=> 'A tree'},
        promptTools:async history=>{if (++count===1) return ['', [{id:'v',name:'observePosition',arguments:{}}]];secondHistory=structuredClone(history);return ['Done',[]];}};
    const agent={name:'bot',bot,prompter,routeResponse:async()=>{},history:{add:async()=>{},save:async()=>{}},
        vision_interpreter:{fp:dir,camera:{width:800,height:512,capture:async()=> 'test'}},
        actions:{runAction:async(_label,fn)=>fn()},self_prompter:{handleUserPromptedCmd:()=>{}}};
    await new TaskAgent(agent).runLoop([{role:'user',content:'look'}]);
    const result=secondHistory.find(turn=>turn.role==='tool');
    assert.match(result.content,/Separate vision model text fallback.*A tree/);
    assert.equal(result.attachments,undefined);
});
