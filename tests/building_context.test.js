import test from 'node:test';
import assert from 'node:assert/strict';
import {executeTool} from '../src/agent/commands/tool_registry.js';
import {compactBuildingInspections, sendToolRequest} from '../src/models/_tool_request.js';
import {TaskAgent} from '../src/agent/agents/task.js';
import {existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {setSettings} from '../src/agent/settings.js';
import {parseBuildingSnapshot} from '../src/agent/building_inspections.js';

test.beforeEach(() => setSettings({building_tools:true}));

const args={minX:0,minY:0,minZ:0,maxX:15,maxY:15,maxZ:15};
const bot={blockAt:({x,y,z})=>x===0&&z===0?null:{name:y===0?'oak_stairs':y===1?'oak_door':y===2?'oak_slab':y===3?'oak_fence':'air',getProperties:()=>({facing:'east',half:'bottom',open:false})}};
test('grid and summary preserve states and unloaded cells in the maximum volume',async()=>{
    const grid=JSON.parse(await executeTool({bot},'inspectBuilding',args));
    const summary=JSON.parse(await executeTool({bot},'inspectBuilding',{...args,detail:'summary'}));
    assert.deepEqual(summary.palette,grid.palette); assert.equal(summary.layers,undefined);
    assert.equal(grid.layers.length,16);
    for (const layer of grid.layers) {
        assert.equal(layer.rows.length,16);
        for (const row of layer.rows) assert.equal(row.split(' ').length,16);
    }
    assert.ok(grid.palette.some(p=>p.unloaded&&p.count));
    assert.ok(grid.palette.some(p=>p.name==='oak_door'&&p.properties.open===false));
    await assert.rejects(executeTool({bot},'inspectBuilding',{...args,detail:'rle'}),/detail/);
});
test('inspectBlocks supports complete results and explicit pagination',async()=>{
    const uniform={blockAt:()=>({name:'oak_stairs',getProperties:()=>({facing:'east'})})};
    const base={x:0,y:0,z:0,radius:4,type:'oak_stairs'};
    const all=JSON.parse(await executeTool({bot:uniform},'inspectBlocks',base));
    const part=JSON.parse(await executeTool({bot:uniform},'inspectBlocks',{...base,limit:10,offset:719}));
    assert.equal(all.blocks.length,729); assert.equal(all.truncated,false); assert.equal(part.total,729); assert.equal(part.blocks.length,10); assert.equal(part.truncated,false);
    const first=JSON.parse(await executeTool({bot:uniform},'inspectBlocks',{...base,limit:10})); assert.equal(first.nextOffset,10); assert.equal(first.truncated,true);
});
test('request compaction preserves IDs, ordering, reasoning, images and original history',async()=>{
    const snapshot=JSON.stringify({bounds:args,palette:[{id:'0',name:'air',count:4096}],layers:[{y:0,rows:['0 '.repeat(1200)]}]});
    const history=[{role:'assistant',content:'',reasoning_content:'reason',tool_calls:[{id:'a',type:'function',function:{name:'inspectBuilding',arguments:'{}'}}]},...['a','b','c'].map(id=>({role:'tool',name:'inspectBuilding',tool_call_id:id,content:snapshot})),{role:'tool',name:'inspectBlock',tool_call_id:'d',content:'small'}];
    const copy=structuredClone(history); const compact=compactBuildingInspections(copy,2);
    assert.match(compact[1].content,/historical_snapshot/); assert.equal(compact[2].content,snapshot); assert.equal(history[1].content,snapshot); assert.equal(compact[1].tool_call_id,'a');
    let sent;const provider={constructor:{prefix:'qwen'},model_name:'test',openai:{chat:{completions:{create:pack=>{sent=pack.messages;return Promise.resolve({choices:[{message:{content:'ok'}}]});}}}}};
    await sendToolRequest(provider,history,'',[],null,{buildingTools:true,maxContextBuildingInspections:0,maxContextImages:0});
    assert.equal(sent[0].reasoning_content,'reason'); assert.match(sent[1].content,/historical_snapshot/); assert.equal(sent[4].content,'small');
});


test('persisted snapshots and invalid limits fall back safely',()=>{
    const content=JSON.stringify({bounds:args,palette:[{id:'0',name:'air',count:4096}],layers:[{y:0,rows:['0 '.repeat(1200)]}]});
    const history=Array.from({length:3},()=>({role:'system',content:`inspectBuilding: ${content}`}));
    const result=compactBuildingInspections(history,NaN);
    assert.match(result[0].content,/historical_snapshot/); assert.match(result[1].content,/historical_snapshot/);
    assert.equal(compactBuildingInspections([{role:'system',content:'inspectBuilding: [failed]'}],0)[0].content,'inspectBuilding: [failed]');
});


test('active task keeps inspections in memory and persists only summaries',async()=>{
    const name=`snapshot-test-${randomUUID()}`, dir=path.join('bots',name);
    setSettings({building_tools:true,agent_max_steps:5,agent_max_tool_calls:10,max_tool_calls_per_response:10});
    const persisted=[],requests=[];
    const provider={constructor:{prefix:'qwen'},model_name:'test',openai:{chat:{completions:{create:pack=>{
        requests.push(pack.messages);
        return Promise.resolve({choices:[{message:requests.length===1?{content:'',tool_calls:[{id:'inspection',type:'function',function:{name:'inspectBuilding',arguments:JSON.stringify(args)}}]}:{content:'done'}}]});
    }}}}};
    const agent={name,bot,prompter:{profile:{},chat_model:provider,promptTools:(h,defs)=>sendToolRequest(provider,h,'',defs,null,{buildingTools:true})},
        history:{add:(_name,text)=>{persisted.push(text);return Promise.resolve();},save:()=>Promise.resolve()},routeResponse:()=>Promise.resolve()};
    const task=new TaskAgent(agent); await task.runLoop([{role:'user',content:'inspect'}],null,true,()=>false,3);
    const tool=requests[1].find(m=>m.tool_call_id==='inspection');
    assert.ok(JSON.parse(tool.content).layers); assert.equal(tool.building_snapshot_file,undefined);
    const record=persisted.find(x=>x.startsWith('inspectBuilding: '));
    assert.match(record,/historical_snapshot/); assert.doesNotMatch(record,/"layers"/);
    assert.doesNotMatch(task.lastResults[0].text,/"layers"/);
    assert.equal(existsSync(dir),false);
});

test('recent inspections and zero limit preserve tool messages, including small grids',async()=>{
    const content=JSON.stringify({bounds:args,palette:[{id:'0',name:'air',count:1}],layers:[{y:0,rows:['0']}]});
    const history=['0','1','2'].map(id=>({role:'tool',name:'inspectBuilding',tool_call_id:id,content}));
    let sent;const provider={constructor:{prefix:'qwen'},model_name:'test',openai:{chat:{completions:{create:pack=>{sent=pack.messages;return Promise.resolve({choices:[{message:{content:'ok'}}]});}}}}};
    await sendToolRequest(provider,history,'',[],null,{buildingTools:true,maxContextBuildingInspections:2});
    assert.match(sent[0].content,/historical_snapshot/); assert.equal(sent[1].content,content); assert.equal(sent[2].content,content);
    assert.deepEqual(sent.map(m=>m.tool_call_id),['0','1','2']);
    await sendToolRequest(provider,history,'',[],null,{buildingTools:true,maxContextBuildingInspections:0});
    assert.ok(sent.every(m=>m.content.includes('historical_snapshot')));
    assert.ok(history.every(m=>m.content===content));
});

test('Brain task loop receives the inspection before taskDone',async()=>{
    const name=`snapshot-test-${randomUUID()}`;
    setSettings({building_tools:true,agent_max_steps:5,agent_max_tool_calls:10,max_tool_calls_per_response:10});
    const requests=[],persisted=[];
    const provider={constructor:{prefix:'deepseek'},model_name:'test',openai:{chat:{completions:{create:pack=>{
        requests.push(pack.messages);
        const call=requests.length===1 ? {id:'inspection',name:'inspectBuilding',arguments:JSON.stringify(args)} : {id:'done',name:'taskDone',arguments:'{"summary":"checked"}'};
        return Promise.resolve({choices:[{message:{content:'',tool_calls:[{id:call.id,type:'function',function:{name:call.name,arguments:call.arguments}}]}}]});
    }}}}};
    const agent={name,bot,prompter:{profile:{},task_model:provider,requestTools:(h,p,d)=>sendToolRequest(provider,h,p,d,null,{buildingTools:true})},
        history:{add:(_n,text)=>{persisted.push(text);return Promise.resolve();},save:()=>Promise.resolve()},routeResponse:()=>Promise.resolve()};
    const result=await new TaskAgent(agent).runLoop([{role:'user',content:'inspect'}],'task',false,()=>false,3);
    assert.equal(result.work_done,true);
    assert.ok(JSON.parse(requests[1].find(m=>m.tool_call_id==='inspection').content).layers);
    assert.doesNotMatch(persisted.find(x=>x.startsWith('inspectBuilding: ')),/"layers"/);
});

test('summary-detail inspections are bounded for memory and logs but kept whole in the active request',()=>{
    const palette=Array.from({length:40},(_,i)=>({id:i.toString(36),name:`block_${i}`,count:i+1}));
    const summary=JSON.stringify({bounds:args,palette});
    assert.equal(parseBuildingSnapshot(summary),null);
    assert.ok(parseBuildingSnapshot(summary,{summaries:true}));
    assert.equal(parseBuildingSnapshot(JSON.stringify({bounds:args,palette,layers:'x'}),{summaries:true}),null);
    const history=[{role:'tool',name:'inspectBuilding',tool_call_id:'s',content:summary}];
    assert.equal(compactBuildingInspections(structuredClone(history),2)[0].content,summary);
    const logged=JSON.parse(compactBuildingInspections(structuredClone(history),0,{summaries:true})[0].content);
    assert.equal(logged.states.length,8); assert.equal(logged.omitted_states,32); assert.equal(logged.states[0].name,'block_39');
});

test('building inspection accepts 128 distinct block states besides air and unloaded cells',async()=>{
    const states=n=>({blockAt:({x,y,z})=>{const i=x+16*z+256*y;
        if (i===n) return null; if (i===n+1) return {name:'air',getProperties:()=>({})};
        return {name:'oak_stairs',getProperties:()=>({variant:String(Math.min(i,n-1))})};}});
    const result=JSON.parse(await executeTool({bot:states(128)},'inspectBuilding',{...args,detail:'summary'}));
    assert.equal(result.palette.length,130);
    assert.ok(result.palette[0].count && result.palette[1].count);
    await assert.rejects(executeTool({bot:states(129)},'inspectBuilding',args),/More than 128 distinct block states/);
});
