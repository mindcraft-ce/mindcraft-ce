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
import mcData from 'minecraft-data';
import { Vec3 } from 'vec3';
import ChunkColumn from 'prismarine-chunk';
import { Prompter } from '../src/models/prompter.js';
import { needsViewerPackages } from './helpers/viewer_packages.js';
import { Ollama } from '../src/models/ollama.js';

class QwenMock { static prefix = 'qwen'; }
const image = (file) => ({type:'image',mimeType:'image/jpeg',path:file});
const completion = (message) => ({choices:[{finish_reason:'stop',message}]});

test('1.21.11 columns keep block identities and are rejected by the older native viewer registry', { skip: needsViewerPackages }, async () => {
    const { assertSupportedViewerVersion, resolveViewerAssetVersion, resolveViewerVersion } = await import('../src/agent/vision/camera.js');
    const version = '1.21.11';
    const data = mcData(version);
    const Column = ChunkColumn(version);
    const column = new Column();
    const positions = [{x:1,y:0,z:1},{x:1,y:1,z:1},{x:1,y:2,z:1}];
    for (const [position, name] of positions.map((position, index) => [position, ['oak_stairs','white_wool','crafting_table'][index]]))
        column.setBlockStateId(position, data.blocksByName[name].minStateId);
    for (const [position, name] of positions.map((position, index) => [position, ['oak_stairs','white_wool','crafting_table'][index]]))
        assert.equal(column.getBlock(position).name, name);

    assert.equal(resolveViewerVersion(version), null);
    assert.equal(resolveViewerAssetVersion(version), '1.21.4');
    assert.equal(resolveViewerAssetVersion('9.9.9'), '1.21.4');
    assert.equal(resolveViewerAssetVersion('1.21.4'), '1.21.4');
    assert.throws(() => assertSupportedViewerVersion(version), error => error.code === 'unsupported_version');
    const oldColumn = ChunkColumn('1.21.4').fromJson(column.toJson());
    assert.notDeepEqual(positions.map(position => oldColumn.getBlock(position).name), ['oak_stairs','white_wool','crafting_table']);
});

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
    setSettings({building_tools:true,allow_vision:true,native_vision:true});
    assert.equal(hasVision(),true);
    agent.prompter.profile.native_vision=false;
    assert.equal(hasVision(),false);
    await assert.rejects(executeTool(agent,'observePosition',{}),/not found or disabled/);
    setSettings({building_tools:true,allow_vision:true,native_vision:false});
    agent.prompter.profile.native_vision=true;
    assert.equal(hasVision(),true);
    delete agent.prompter.profile.native_vision;
    assert.equal(hasVision(),false);
    setSettings({building_tools:true,allow_vision:false,native_vision:true});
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
    provider.openai={chat:{completions:{create:pack=>{packs.push(pack); return Promise.resolve(completion({content:'',reasoning_content:'thinking',tool_calls:[{id:'a',function:{name:'observePosition',arguments:'{}'}},{id:'b',function:{name:'observePosition',arguments:'{}'}}]}));}}}};
    const [text,calls]=await sendToolRequest(provider,[],'prompt',[],null,{nativeVision:true});
    const history=[toolCallMessage(text,calls),{role:'tool',tool_call_id:'a',content:'first',attachments:[image(a)]}, {role:'tool',tool_call_id:'b',content:'second',attachments:[image(b)]}];
    await sendToolRequest(provider,history,'prompt',[],null,{nativeVision:true,maxContextImages:1});
    const sent=packs[1].messages;
    assert.equal(sent[1].reasoning_content,'thinking');
    assert.equal(sent[2].tool_call_id,'a'); assert.match(sent[2].content,/omitted/);
    assert.equal(sent[3].tool_call_id,'b'); assert.equal(sent[3].content[1].image_url.url,'data:image/jpeg;base64,c2Vjb25k');
    assert.equal(history[2].attachments[0].path,b);
    assert.ok(!JSON.stringify(history).includes('c2Vjb25k'));
    await rm(b); await sendToolRequest(provider,history,'prompt',[],null,{nativeVision:true,maxContextImages:2});
    assert.match(packs[2].messages[3].content,/unavailable/);
});

test('non-Qwen providers never receive native image attachments', async () => {
    let sent; const provider={model_name:'text',openai:{chat:{completions:{create:p=>{sent=p;return Promise.resolve(completion({content:'ok'}));}}}}};
    await sendToolRequest(provider,[{role:'tool',tool_call_id:'id',content:'saved',attachments:[image('missing')]}],'',[],null,{nativeVision:true});
    assert.match(sent.messages[0].content,/no configured native/);
    assert.equal(sent.messages[0].attachments,undefined);
});

test('vision tool validation, camera errors and captured pose use the action manager', async () => {
    setSettings({building_tools:true,allow_vision:true});
    let lookedAt;
    const bot={entity:{position:{x:1,y:64,z:2},height:1.6,yaw:0,pitch:0},players:{},entities:{},look:async()=>{},lookAt:pos=>{lookedAt=pos;return Promise.resolve();}};
    const agent={bot,prompter:{profile:{native_vision:true}},vision_interpreter:{fp:'shots',camera:{width:800,height:512,capture:()=>Promise.resolve('test')}},actions:{runAction:async (_label,fn)=>await fn()}};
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
    setSettings({building_tools:true,allow_vision:true,agent_max_steps:4});
    const dir=await mkdtemp(path.join(os.tmpdir(),'vision-loop-')); t.after(()=>rm(dir,{recursive:true,force:true}));
    await writeFile(path.join(dir,'test.jpg'),'picture');
    const bot={entity:{position:{x:1,y:64,z:2},height:1.6,yaw:0,pitch:0},players:{},look:async()=>{}};
    const saved=[], requests=[]; const model=new QwenMock(); model.capabilities={tool_image_input:true}; model.model_name='test';
    model.openai={chat:{completions:{create:pack=>{requests.push(pack);return Promise.resolve(requests.length===1
        ? completion({content:'',tool_calls:[{id:'v',function:{name:'observePosition',arguments:'{}'}},{id:'s',function:{name:'stats',arguments:'{}'}}]})
        : completion({content:'seen'}));}}}};
    const agent={name:'bot',bot,prompter:{profile:{native_vision:true},chat_model:model,promptTools:(h,defs)=>sendToolRequest(model,h,'prompt',defs,null,{nativeVision:true})},
        history:{add:(...v)=>Promise.resolve(saved.push(v)),save:async()=>{}},vision_interpreter:{fp:dir,camera:{width:800,height:512,capture:()=>Promise.resolve('test')}},
        actions:{runAction:async (_label,fn)=>await fn()},self_prompter:{handleUserPromptedCmd:()=>{}},routeResponse:async()=>{}};
    // A second call verifies parallel tool-call associations even if stats fails on this mock bot.
    const result=await new TaskAgent(agent).runLoop([{role:'user',content:'look'}]);
    assert.equal(result.chat_response,'seen');
    const messages=requests[1].messages; const visual=messages.find(m=>m.tool_call_id==='v');
    assert.equal(visual.content[1].image_url.url,'data:image/jpeg;base64,cGljdHVyZQ==');
    assert.ok(messages.some(m=>m.tool_call_id==='s'));
    assert.ok(!JSON.stringify(saved).includes('cGljdHVyZQ=='));
});

test('camera failures and stop leave no successful image result', async () => {
    setSettings({building_tools:true,allow_vision:true});
    const bot=new EventEmitter();
    Object.assign(bot,{entity:{position:{x:1,y:64,z:2},height:1.6,yaw:0,pitch:0},players:{}});
    const agent={bot,prompter:{profile:{native_vision:true}},clearBotLogs(){},requestInterrupt(){}};
    agent.actions=new ActionManager(agent);
    agent.vision_interpreter={fp:'shots',camera:{capture:()=>Promise.reject(new Error('render failed'))}};
    const failed=await executeTool(agent,'observePosition',{});
    assert.equal(failed.status,'failed'); assert.match(failed.text,/render failed/); assert.equal(failed.attachments,undefined);
    agent.vision_interpreter={fp:'shots',camera:null,cameraError:Object.assign(new Error('Native vision is unsupported for Minecraft 1.21.11.'),{code:'unsupported_version'})};
    const unsupported=await executeTool(agent,'observePosition',{});
    assert.equal(unsupported.status,'failed'); assert.equal(unsupported.code,'unsupported_version'); assert.match(unsupported.text,/unsupported for Minecraft 1\.21\.11/);
    agent.vision_interpreter={fp:'shots',camera:{capture:()=>new Promise(()=>{})}};
    const pending=executeTool(agent,'observePosition',{});
    await new Promise(resolve=>setTimeout(resolve,400));
    await agent.actions.stop();
    const stopped=await pending;
    assert.equal(stopped.status,'cancelled'); assert.equal(stopped.attachments,undefined);
});

test('observeFrom refuses an unloaded destination without taking a screenshot', async () => {
    setSettings({building_tools:true,allow_vision:true});
    const bot=new EventEmitter(); Object.assign(bot,{entity:{position:{x:0,y:64,z:0}},blockAt:()=>null});
    const agent={bot,prompter:{profile:{native_vision:true}},clearBotLogs(){},requestInterrupt(){}};
    agent.actions=new ActionManager(agent);
    const result=await executeTool(agent,'observeFrom',{x:10,y:64,z:10});
    assert.equal(result.status,'failed'); assert.match(result.text,/not loaded/); assert.equal(result.attachments,undefined);
});

function observeFixture(goto) {
    const bot=new EventEmitter();
    Object.assign(bot,{registry:mcData('1.21.4'),entity:{position:new Vec3(0.5,64,0.5),height:1.6,yaw:0,pitch:0},blockAt:()=>({name:'air'})});
    const previous={previous:true};let selected,stops=0,captures=0;
    bot.pathfinder={movements:previous,setMovements(value){this.movements=value;if(value!==previous) selected=value;},
        setGoal(goal){assert.equal(goal,null);stops++;},goto:goal=>goto(bot,goal)};
    const agent={bot,prompter:{profile:{native_vision:true}},clearBotLogs(){},requestInterrupt(){},
        vision_interpreter:{fp:'shots',camera:{width:800,height:512,capture:()=>{captures++;return Promise.resolve('test');}}}};
    agent.actions=new ActionManager(agent);
    return {agent,bot,previous,selected:()=>selected,stops:()=>stops,captures:()=>captures};
}

test('observeFrom uses collision-only movement and restores configuration before capture',async()=>{
    setSettings({building_tools:true,allow_vision:true});
    const f=observeFixture(bot=>{bot.entity.position=new Vec3(2.5,64,3.5);return Promise.resolve();});
    const result=await executeTool(f.agent,'observeFrom',{x:2,y:64,z:3});
    assert.equal(result.status,'ok');assert.equal(f.captures(),1);
    assert.equal(f.selected().canDig,false);assert.equal(f.selected().allow1by1towers,false);
    assert.deepEqual(f.selected().scafoldingBlocks,[]);assert.equal(f.bot.pathfinder.movements,f.previous);
    assert.equal(f.stops(),1);
});

test('observeFrom does not capture after movement failure or interruption near the destination',async()=>{
    setSettings({building_tools:true,allow_vision:true});
    for(const move of [()=>Promise.reject(new Error('No path')),()=>Promise.resolve(false),bot=>{bot.interrupt_code=true;return Promise.resolve();}]) {
        const f=observeFixture(move);
        const result=await executeTool(f.agent,'observeFrom',{x:0,y:64,z:0});
        assert.equal(result.status,'failed');assert.equal(f.captures(),0);
        assert.equal(f.bot.pathfinder.movements,f.previous);assert.equal(f.stops(),1);
    }
});

test('observeFrom stops a walk that makes no progress instead of waiting out its timeout',async t=>{
    setSettings({building_tools:true,allow_vision:true});
    t.mock.timers.enable({apis:['setInterval','Date']});
    const f=observeFixture(()=>new Promise(()=>{}));
    const pending=executeTool(f.agent,'observeFrom',{x:2,y:64,z:3,timeoutMs:120000});
    for(let i=0;i<20;i++) await new Promise(resolve=>setImmediate(resolve));
    t.mock.timers.tick(12500);
    const result=await pending;
    assert.equal(result.status,'failed');assert.equal(result.code,'stuck');
    assert.equal(f.captures(),0);assert.equal(f.bot.pathfinder.movements,f.previous);
});

test('an unreachable viewpoint suggests separate movement and never retries destructively',async()=>{
    setSettings({building_tools:true,allow_vision:true});
    let calls=0;
    const f=observeFixture(()=>{calls++;return Promise.reject(new Error('No path'));});
    const result=await executeTool(f.agent,'observeFrom',{x:2,y:64,z:3});
    assert.equal(result.status,'failed');assert.match(result.text,/move separately.*observePosition/);
    assert.equal(calls,1);assert.equal(f.captures(),0);assert.equal(f.selected().canDig,false);
    assert.equal(f.bot.pathfinder.movements,f.previous);
});

test('a separate walk can be followed by an observation at the reached position',async()=>{
    setSettings({building_tools:true,allow_vision:true});
    const f=observeFixture(bot=>{bot.entity.position=new Vec3(2.5,64,3.5);return Promise.resolve();});
    const moved=await executeTool(f.agent,'walkToCoordinates',{x:2,y:64,z:3});
    assert.equal(moved.status,'ok');assert.equal(f.captures(),0);
    const observed=await executeTool(f.agent,'observePosition',{});
    assert.equal(observed.status,'ok');assert.equal(f.captures(),1);
    assert.deepEqual(observed.metadata.actualPosition,{x:2.5,y:64,z:3.5});
});

test('observeFrom timeout and cancellation restore movement without late cleanup or capture',async()=>{
    setSettings({building_tools:true,allow_vision:true});
    let finish;const f=observeFixture(()=>new Promise(resolve=>{finish=resolve;}));
    const timeout=await executeTool(f.agent,'observeFrom',{x:0,y:64,z:0,timeoutMs:1000});
    assert.equal(timeout.status,'failed');assert.equal(timeout.code,'timeout');assert.match(timeout.text,/move separately.*observePosition/);assert.equal(f.captures(),0);
    assert.equal(f.bot.pathfinder.movements,f.previous);assert.equal(f.stops(),1);
    finish();await new Promise(resolve=>setImmediate(resolve));assert.equal(f.stops(),1);
    const pending=executeTool(f.agent,'observeFrom',{x:0,y:64,z:0});
    await new Promise(resolve=>setImmediate(resolve));await f.agent.actions.stop();
    assert.equal((await pending).status,'cancelled');assert.equal(f.captures(),0);
    assert.equal(f.bot.pathfinder.movements,f.previous);assert.equal(f.stops(),2);
    const newMovements={newAction:true};f.bot.pathfinder.movements=newMovements;
    finish();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.bot.pathfinder.movements,newMovements);assert.equal(f.stops(),2);
});

test('a text-only model receives a separate vision model description, not an image', async t => {
    setSettings({building_tools:true,allow_vision:true,agent_max_steps:3});
    const dir=await mkdtemp(path.join(os.tmpdir(),'vision-fallback-')); t.after(()=>rm(dir,{recursive:true,force:true}));
    await writeFile(path.join(dir,'test.jpg'),'picture');
    const bot={entity:{position:{x:0,y:64,z:0},height:1.6,yaw:0,pitch:0},players:{}};
    let count=0, secondHistory;
    const prompter={profile:{native_vision:true,vision_model:{api:'qwen'}},chat_model:{},vision_model:{sendVisionRequest:()=>Promise.resolve('A tree')},
        promptTools:history=>{if (++count===1) return Promise.resolve(['', [{id:'v',name:'observePosition',arguments:{}}]]);secondHistory=structuredClone(history);return Promise.resolve(['Done',[]]);}};
    const agent={name:'bot',bot,prompter,routeResponse:async()=>{},history:{add:async()=>{},save:async()=>{}},
        vision_interpreter:{fp:dir,camera:{width:800,height:512,capture:()=>Promise.resolve('test')}},
        actions:{runAction:async (_label,fn)=>await fn()},self_prompter:{handleUserPromptedCmd:()=>{}}};
    await new TaskAgent(agent).runLoop([{role:'user',content:'look'}]);
    const result=secondHistory.find(turn=>turn.role==='tool');
    assert.match(result.content,/Screenshot described in text by the vision model.*A tree/);
    assert.equal(result.attachments,undefined);
});

test('without a vision_model the fallback describes the image with the chat model, as legacy vision does', async t => {
    setSettings({building_tools:true,allow_vision:true,agent_max_steps:3});
    const dir=await mkdtemp(path.join(os.tmpdir(),'vision-default-')); t.after(()=>rm(dir,{recursive:true,force:true}));
    await writeFile(path.join(dir,'test.jpg'),'picture');
    const run=async chat=>{
        let count=0, secondHistory;
        const prompter={profile:{native_vision:true},chat_model:chat,vision_model:chat,
            promptTools:history=>{if (++count===1) return Promise.resolve(['', [{id:'v',name:'observePosition',arguments:{}}]]);secondHistory=structuredClone(history);return Promise.resolve(['Done',[]]);}};
        const agent={name:'bot',bot:{entity:{position:{x:0,y:64,z:0},height:1.6,yaw:0,pitch:0},players:{}},prompter,routeResponse:async()=>{},history:{add:async()=>{},save:async()=>{}},
            vision_interpreter:{fp:dir,camera:{width:800,height:512,capture:()=>Promise.resolve('test')}},
            actions:{runAction:async (_label,fn)=>await fn()},self_prompter:{handleUserPromptedCmd:()=>{}}};
        await new TaskAgent(agent).runLoop([{role:'user',content:'look'}]);
        return secondHistory.find(turn=>turn.role==='tool');
    };
    assert.match((await run({sendVisionRequest:()=>Promise.resolve('A lake')})).content,/by the vision model\]: A lake/);
    const none=await run({});
    assert.match(none.content,/Image saved/);assert.equal(none.attachments,undefined);
});

test('cancelling a pending separate vision fallback exits before the late result can be recorded', async t => {
    setSettings({building_tools:true,allow_vision:true,agent_max_steps:3});
    const dir=await mkdtemp(path.join(os.tmpdir(),'vision-cancel-')); t.after(()=>rm(dir,{recursive:true,force:true}));
    await writeFile(path.join(dir,'test.jpg'),'picture');
    let releaseVision;
    const visionPending = new Promise(resolve => { releaseVision = resolve; });
    let promptCount=0; const saved=[]; const narrated=[];
    const prompter={profile:{native_vision:true,vision_model:{api:'qwen'}},chat_model:{},
        promptTools:()=>{promptCount++;return promptCount===1
            ? Promise.resolve(['', [{id:'v',name:'observePosition',arguments:{}}]])
            : Promise.reject(new Error('runLoop must exit while vision is pending'));},
        vision_model:{sendVisionRequest:()=>visionPending}};
    const agent={name:'bot',bot:{entity:{position:{x:0,y:64,z:0},height:1.6,yaw:0,pitch:0},players:{}},prompter,
        history:{add:(...args)=>saved.push(args),save:async()=>{}},
        vision_interpreter:{fp:dir,camera:{width:800,height:512,capture:()=>Promise.resolve('test')}},
        actions:{runAction:async (_label,fn)=>await fn()},self_prompter:{handleUserPromptedCmd:()=>{}},
        routeResponse:(...args)=>narrated.push(args)};
    const task = new TaskAgent(agent);
    const running = task.runLoop([{role:'user',content:'look'}]);
    for (let attempt = 0; attempt < 60 && task.pendingVisionRequest === null; attempt++)
        await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(task.pendingVisionRequest !== null, true);
    let settled=false; running.finally(()=>{settled=true;});
    task.cancelTask();
    await Promise.race([running, new Promise((_,reject)=>setTimeout(()=>reject(new Error('cancelled runLoop did not exit')),1000))]);
    assert.equal(settled, true);
    assert.equal(task.lastResults.length, 0);
    assert.equal(saved.some(args => JSON.stringify(args).includes('late vision')), false);
    assert.equal(narrated.some(args => JSON.stringify(args).includes('late vision')), false);

    releaseVision('late vision');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(task.lastResults.length, 0);
    assert.equal(saved.some(args => JSON.stringify(args).includes('late vision')), false);
    assert.equal(narrated.some(args => JSON.stringify(args).includes('late vision')), false);
});

test('real Prompter cancellation aborts pending vision, isolates a new task, and drops a late result', async t => {
    setSettings({base_profile:'assistant',num_examples:0,building_tools:true,allow_vision:true,agent_max_steps:3});
    const dir=await mkdtemp(path.join(os.tmpdir(),'real-vision-cancel-')); t.after(()=>rm(dir,{recursive:true,force:true}));
    await writeFile(path.join(dir,'test.jpg'),'picture');
    let releaseOld, firstSignal, calls=0;
    const oldVision = new Promise(resolve => { releaseOld = resolve; });
    const provider={sendVisionRequest:(_messages,_system,_image,signal)=>{
        calls++;
        if(calls===1) { firstSignal=signal; return oldVision; }
        return Promise.resolve('new vision');
    }};
    const saved=[], narrated=[];
    const agent={name:'real-vision-test',bot:{entity:{position:{x:0,y:64,z:0},height:1.6,yaw:0,pitch:0},players:{}},
        history:{add:(...args)=>saved.push(args),save:async()=>{}},
        vision_interpreter:{fp:dir,camera:{width:800,height:512,capture:()=>Promise.resolve('test')}},
        actions:{runAction:async (_label,fn)=>await fn()},self_prompter:{handleUserPromptedCmd:()=>{}},
        routeResponse:(...args)=>narrated.push(args)};
    const prompter=new Prompter(agent,{name:agent.name,model:'ollama/test',vision_model:'ollama/test',native_vision:true,tool_narration:'none'});
    prompter.usage.file=null; prompter.vision_model=provider; agent.prompter=prompter;
    const call={id:'v',name:'observePosition',arguments:{}};
    prompter.promptTools=()=>Promise.resolve(['',[call]]);
    const task=new TaskAgent(agent);
    const oldTask=task.runLoop([{role:'user',content:'old'}]);
    for(let attempt=0;attempt<100&&calls===0;attempt++) await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(calls,1);
    task.cancelTask();
    await Promise.race([oldTask,new Promise((_,reject)=>setTimeout(()=>reject(new Error('real Prompter cancellation did not end runLoop')),1000))]);
    assert.equal(firstSignal.aborted,true);

    let taskPrompts=0;
    prompter.requestTools=()=>Promise.resolve(taskPrompts++===0?['',[call]]:['{"work_done":true}',[]]);
    await task.performTask('new', '', {});
    assert.equal(calls,2);
    assert.equal(saved.some(args=>JSON.stringify(args).includes('new vision')),true);

    releaseOld('old late vision');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(task.lastResults.some(result=>JSON.stringify(result).includes('old late vision')),false);
    assert.equal(saved.some(args=>JSON.stringify(args).includes('old late vision')),false);
    assert.equal(narrated.some(args=>JSON.stringify(args).includes('old late vision')),false);
});

test('real Prompter cancellation consumes a late vision rejection', async t => {
    setSettings({base_profile:'assistant',num_examples:0,building_tools:true,allow_vision:true,agent_max_steps:3});
    const dir=await mkdtemp(path.join(os.tmpdir(),'real-vision-reject-')); t.after(()=>rm(dir,{recursive:true,force:true}));
    await writeFile(path.join(dir,'test.jpg'),'picture');
    let rejectOld, calls=0;
    const oldVision = new Promise((_,reject) => { rejectOld = reject; });
    const provider={sendVisionRequest:()=>{calls++;return oldVision;}};
    const saved=[];
    const agent={name:'real-vision-reject-test',bot:{entity:{position:{x:0,y:64,z:0},height:1.6,yaw:0,pitch:0},players:{}},
        history:{add:(...args)=>saved.push(args),save:async()=>{}},
        vision_interpreter:{fp:dir,camera:{width:800,height:512,capture:()=>Promise.resolve('test')}},
        actions:{runAction:async (_label,fn)=>await fn()},self_prompter:{handleUserPromptedCmd:()=>{}},routeResponse:async()=>{}};
    const prompter=new Prompter(agent,{name:agent.name,model:'ollama/test',vision_model:'ollama/test',native_vision:true,tool_narration:'none'});
    prompter.usage.file=null; prompter.vision_model=provider; agent.prompter=prompter;
    prompter.promptTools=()=>Promise.resolve(['',[{id:'v',name:'observePosition',arguments:{}}]]);
    const task=new TaskAgent(agent);
    const unhandled=[]; const onUnhandled=error=>unhandled.push(error);
    process.on('unhandledRejection',onUnhandled); t.after(()=>process.off('unhandledRejection',onUnhandled));
    const running=task.runLoop([{role:'user',content:'reject'}]);
    for(let attempt=0;attempt<100&&calls===0;attempt++) await new Promise(resolve=>setTimeout(resolve,10));
    task.cancelTask();
    await Promise.race([running,new Promise((_,reject)=>setTimeout(()=>reject(new Error('real Prompter rejection cancellation did not end runLoop')),1000))]);
    rejectOld(new Error('late provider failure'));
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(unhandled,[]);
    assert.equal(saved.some(args=>JSON.stringify(args).includes('late provider failure')),false);
});

test('separate vision respects the configured request timeout', {timeout: 1000}, async t => {
    const watchdog = setTimeout(() => {}, 1000);
    t.after(() => clearTimeout(watchdog));
    let providerSignal;
    const prompter = Object.assign(Object.create(Prompter.prototype), {
        profile: {request_timeout_seconds: 0.05},
        cancelEpoch: 0,
        roleEpochs: new Map(),
        pendingControllers: new Set(),
        usage: {run: (_role, callback) => callback()},
        vision_model: {
            sendVisionRequest(_messages, _system, _image, signal) {
                providerSignal = signal;
                return new Promise(() => {});
            },
        },
    });

    await assert.rejects(prompter.requestVision([], 'Describe this scene.', Buffer.alloc(0)), {name: 'TimeoutError'});
    assert.equal(providerSignal.aborted, true);
    assert.equal(prompter.pendingControllers.size, 0);
});

test('cancelled Ollama vision requests stop during retry backoff', {timeout: 1000}, async () => {
    const model = new Ollama('vision-test');
    const firstAttempt = Promise.withResolvers();
    const controller = new AbortController();
    let attempts = 0;
    model.send = async () => {
        attempts++;
        firstAttempt.resolve();
        throw Object.assign(new Error('Service unavailable'), {status: 503});
    };

    const request = model.sendVisionRequest([], 'Describe this scene.', Buffer.alloc(0), controller.signal);
    await firstAttempt.promise;
    await new Promise(resolve => setImmediate(resolve));
    controller.abort();
    await assert.rejects(request, {name: 'AbortError'});
    assert.equal(attempts, 1);
});
