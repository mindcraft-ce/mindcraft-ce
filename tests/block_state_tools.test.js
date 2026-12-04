import test from 'node:test';
import assert from 'node:assert/strict';
import mcData from 'minecraft-data';
import { Vec3 } from 'vec3';
import { executeTool, getToolDefinitions } from '../src/agent/commands/tool_registry.js';
import { TaskAgent, isTerrainObservationRequest } from '../src/agent/agents/task.js';
import { setSettings } from '../src/agent/settings.js';

function fixture({cheat = true, acknowledge = true} = {}) {
    let current = {name:'oak_stairs', getProperties:()=>({facing:'east', half:'bottom', shape:'straight'})};
    const sent = [];
    const bot = {registry:mcData('1.21.4'), modes:{isOn:()=>cheat}, blockAt:()=>current,
        chat:message=>{sent.push(message); if (acknowledge) current={name:'oak_stairs',getProperties:()=>({facing:'north',half:'bottom',shape:'straight'})};}};
    return {agent:{bot,actions:{runAction:async (_label,fn)=>fn()}},sent,setBlock:value=>{current=value;}};
}

test('inspect tools expose actual block properties and report unloaded chunks', async () => {
    const {agent,setBlock}=fixture();
    const names=getToolDefinitions(agent).map(t=>t.function.name);
    assert.ok(names.includes('inspectBlock') && names.includes('inspectBlocks'));
    const result=JSON.parse(await executeTool(agent,'inspectBlock',{x:1,y:64,z:2}));
    assert.equal(result.properties.facing,'east');
    const batch=JSON.parse(await executeTool(agent,'inspectBlocks',{x:1,y:64,z:2,radius:1,type:'oak_stairs'}));
    assert.equal(batch.blocks.length,27);
    await assert.rejects(executeTool(agent,'inspectBlocks',{x:1,y:64,z:2,radius:5,type:'oak_stairs'}),/Radius/);
    await assert.rejects(executeTool(agent,'inspectBlocks',{x:1,y:64,z:2,radius:1}),/type/);
    setBlock(null);
    assert.equal(JSON.parse(await executeTool(agent,'inspectBlock',{x:1,y:64,z:2})).loaded,false);
});

test('building inspection represents multiple states, air and unloaded cells with explicit coordinates', async () => {
    const at=(name,properties={})=>({name,getProperties:()=>properties});
    const bot={blockAt:({x,y,z})=>{
        if (x===0 && y===64 && z===0) return at('oak_stairs',{facing:'north',half:'bottom'});
        if (x===1 && y===64 && z===0) return at('oak_stairs',{facing:'east',half:'bottom'});
        if (x===0 && y===64 && z===1) return null;
        if (y===65) return at('oak_planks');
        return at('air');
    }};
    const args={minX:0,minY:64,minZ:0,maxX:1,maxY:65,maxZ:1};
    const data=JSON.parse(await executeTool({bot},'inspectBuilding',args));
    const get=(x,y,z)=>{
        const id=data.layers[y-64].rows[z].split(' ')[x];
        return data.palette.find(p=>p.id===id);
    };
    assert.equal(get(0,64,0).properties.facing,'north');
    assert.equal(get(1,64,0).properties.facing,'east');
    assert.equal(get(0,64,1).unloaded,true);
    assert.equal(get(1,64,1).name,'air');
    assert.equal(get(1,65,1).name,'oak_planks');
    assert.equal(get(1,65,1).count,4);
    await assert.rejects(executeTool({bot},'inspectBuilding',{...args,maxX:16}),/bounds/);
    await assert.rejects(executeTool({bot},'inspectBuilding',{...args,minY:66}),/bounds/);
});

test('placement validates requested state, sends it, and verifies the server state', async () => {
    const {agent,sent}=fixture();
    const args={type:'oak_stairs',x:1,y:64,z:2,properties:{facing:'north',half:'bottom'}};
    const schema=getToolDefinitions(agent).find(t=>t.function.name==='placeBlockAt').function.parameters;
    assert.equal(schema.properties.properties.type,'object');
    const result=await executeTool(agent,'placeBlockAt',args);
    assert.equal(result.status,'ok');
    assert.match(result.text,/verified/);
    assert.deepEqual(sent,['/setblock 1 64 2 oak_stairs[facing=north,half=bottom]']);
    await executeTool(agent,'placeBlockAt',args);
    assert.equal(sent.length,1);
    await assert.rejects(executeTool(agent,'placeBlockAt',{...args,properties:{facing:'north] run op x'}}),/Invalid state/);
    await assert.rejects(executeTool(agent,'placeBlockAt',{...args,properties:{facing:3}}),/Invalid state/);
    assert.equal(sent.length,1);
});

test('unconfirmed placement is reported as a failure and unsupported normal mode states do not change the world', async () => {
    const a=fixture({acknowledge:false});
    const args={type:'oak_stairs',x:1,y:64,z:2,properties:{facing:'north'}};
    const result=await executeTool(a.agent,'placeBlockAt',args);
    assert.equal(result.status,'failed');
    assert.equal(result.code,'state_mismatch');
    assert.match(result.text,/east/);
    const b=fixture({cheat:false});
    const unsupported=await executeTool(b.agent,'placeBlockAt',{...args,properties:{shape:'inner_left'}});
    assert.equal(unsupported.code,'unsupported_state');
    assert.equal(b.sent.length,0);
});

test('normal stair placement waits for rotation and checks the resulting facing', async () => {
    let placed=false; const calls=[];
    const target=new Vec3(1,64,2), support=target.offset(0,-1,0);
    const bot={registry:mcData('1.21.4'),modes:{isOn:()=>false},output:'',game:{gameMode:'creative'},
        entity:{position:new Vec3(1,64,5)},inventory:{findInventoryItem:()=>({name:'oak_stairs'})},
        blockAt:pos=>pos.equals(support) ? {name:'stone',position:support} : pos.equals(target) && placed
            ? {name:'oak_stairs',position:target,getProperties:()=>({facing:'east',half:'bottom'})} : {name:'air',position:pos,getProperties:()=>({})},
        equip:async()=>{},look:async (...args)=>calls.push(args),
        _placeBlockWithOptions:async (_block,_face,options)=>{assert.equal(options.forceLook,'ignore'); placed=true;}};
    const agent={bot,actions:{runAction:async (_label,fn)=>fn()}};
    const result=await executeTool(agent,'placeBlockAt',{type:'oak_stairs',x:1,y:64,z:2,properties:{facing:'east',half:'bottom'}});
    assert.equal(result.status,'ok');
    assert.deepEqual(calls,[[-Math.PI/2,0,false]]);
});

test('terrain tasks cannot call or re-request inspectBlocks; construction tasks retain it', async () => {
    setSettings({agent_max_steps:5, agent_max_tool_calls:20, max_tool_calls_per_response:12});
    assert.equal(isTerrainObservationRequest('看看我面前是什么地形'),true);
    assert.equal(isTerrainObservationRequest('Describe the terrain'),true);
    assert.equal(isTerrainObservationRequest('检查楼梯的方向'),false);
    let step=0, readCount=0;
    const agent={name:'Andy',bot:{blockAt:()=>{readCount++;throw new Error('must not inspect');}},
        prompter:{profile:{},requestTools:async (history,_prompt,tools)=>{
            assert.ok(!tools.some(t=>['inspectBlocks','inspectBuilding'].includes(t.function.name)));
            if (++step===1) return ['', [{id:'one',name:'inspectBlocks',arguments:{x:0,y:64,z:0,type:'grass_block'}}]];
            if (step===2) {
                assert.match(history.at(-1).content,/not granted/);
                return ['', [{id:'two',name:'requestTools',arguments:{names:['inspectBlocks','inspectBuilding'],reason:'terrain'}}]];
            }
            assert.match(history.at(-1).content,/Unavailable: inspectBlocks, inspectBuilding/);
            return ['', [{id:'done',name:'taskDone',arguments:{summary:'Observed visually'}}]];
        }},routeResponse:async()=>{}};
    const task=new TaskAgent(agent);
    assert.equal((await task.performTask('查看玩家面前的地形')).work_done,true);
    assert.equal(readCount,0);
    let available;
    const building=new TaskAgent({name:'Andy',prompter:{profile:{},requestTools:async (_h,_p,tools)=>{
        available=tools;return ['', [{id:'done',name:'taskDone',arguments:{summary:'done'}}]];
    }},routeResponse:async()=>{}});
    await building.performTask('检查建筑中楼梯的朝向');
    assert.ok(available.some(t=>t.function.name==='inspectBlocks'));
    assert.ok(available.some(t=>t.function.name==='inspectBuilding'));
});

test('mixed terrain and construction objectives keep inspection available', async () => {
    const objective = '\u5148\u770b\u5730\u5f62\uff0c\u518d\u68c0\u67e5\u623f\u5b50\u7684\u697c\u68af';
    assert.equal(isTerrainObservationRequest(objective), false);
    assert.equal(isTerrainObservationRequest('Inspect terrain, then check the stairs'), false);
    let available;
    const task = new TaskAgent({name:'Andy', prompter:{profile:{}, requestTools:(_history,_prompt,tools)=>{
        available=tools;
        return ['', [{id:'done',name:'taskDone',arguments:{summary:'done'}}]];
    }},routeResponse:async()=>{}});
    await task.performTask(objective);
    assert.ok(available.some(t=>t.function.name==='inspectBuilding'));
});

test('a construction update restores inspection tools after a terrain-only objective', async () => {
    const queue = {items:[], drain() { return this.items.splice(0); }};
    let step=0;
    const agent={name:'Andy',prompter:{profile:{},requestTools:(_history,_prompt,tools)=>{
        if (++step===1) {
            assert.ok(!tools.some(t=>t.function.name==='inspectBuilding'));
            queue.items.push({type:'context',source:'player',message:'\u68c0\u67e5\u697c\u68af'});
            return ['', [{id:'request',name:'requestTools',arguments:{names:[]}}]];
        }
        assert.ok(tools.some(t=>t.function.name==='inspectBuilding'));
        return ['', [{id:'done',name:'taskDone',arguments:{summary:'done'}}]];
    }},routeResponse:async()=>{}};
    await new TaskAgent(agent,queue).performTask('\u67e5\u770b\u5730\u5f62');
    assert.equal(step, 2);
});
