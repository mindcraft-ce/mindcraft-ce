import test from 'node:test';
import assert from 'node:assert/strict';
import mcData from 'minecraft-data';
import { Vec3 } from 'vec3';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { ActionManager } from '../src/agent/action_manager.js';
import { guardBotActions } from '../src/agent/action_context.js';
import { executeTool, getToolDefinitions } from '../src/agent/commands/tool_registry.js';
import { TaskAgent } from '../src/agent/agents/task.js';
import { setSettings } from '../src/agent/settings.js';

function fixture({cheat = true, acknowledge = true} = {}) {
    let current = {name:'oak_stairs', getProperties:()=>({facing:'east', half:'bottom', shape:'straight'})};
    const sent = [];
    const bot = {registry:mcData('1.21.4'), modes:{isOn:()=>cheat}, blockAt:()=>current,
        chat:message=>{sent.push(message); if (acknowledge) current={name:'oak_stairs',getProperties:()=>({facing:'north',half:'bottom',shape:'straight'})};}};
    return {agent:{bot,actions:{runAction:(_label,fn)=>Promise.resolve().then(fn)}},sent,setBlock:value=>{current=value;}};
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

test('placeBlockAt requires the exact requested block name before and after placement', async () => {
    const f=fixture({acknowledge:false});
    f.setBlock({name:'grass_block',getProperties:()=>({})});
    const result=await executeTool(f.agent,'placeBlockAt',{type:'dirt',x:1,y:64,z:2});
    assert.deepEqual(f.sent,['/setblock 1 64 2 dirt']);
    assert.equal(result.status,'failed');
    assert.equal(result.code,'state_mismatch');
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
        equip:async()=>{},look:(...args)=>Promise.resolve(calls.push(args)),
        _placeBlockWithOptions:(_block,_face,options)=>Promise.resolve().then(()=>{assert.equal(options.forceLook,'ignore'); placed=true;})};
    const agent={bot,actions:{runAction:(_label,fn)=>Promise.resolve().then(fn)}};
    const result=await executeTool(agent,'placeBlockAt',{type:'oak_stairs',x:1,y:64,z:2,properties:{facing:'east',half:'bottom'}});
    assert.equal(result.status,'ok');
    assert.deepEqual(calls,[[-Math.PI/2,0,false]]);
});

test('terrain and mixed construction tasks retain inspection tools with terrain guidance', async () => {
    setSettings({agent_max_steps:5, agent_max_tool_calls:20, max_tool_calls_per_response:12});
    const seen = [];
    const task = new TaskAgent({name:'Andy', prompter:{profile:{}, requestTools:(_history,_prompt,tools)=>{
        seen.push(tools);
        return ['', [{id:'done',name:'taskDone',arguments:{summary:'done'}}]];
    }}, routeResponse:async()=>{}});
    await task.performTask('Observe the terrain');
    await task.performTask('Observe the terrain and inspect the stairs in the house');
    for (const tools of seen) {
        const inspectBlocks = tools.find(t=>t.function.name==='inspectBlocks');
        const inspectBuilding = tools.find(t=>t.function.name==='inspectBuilding');
        assert.match(inspectBlocks.function.description, /never use.*terrain/i);
        assert.match(inspectBuilding.function.description, /not for terrain/i);
    }
});

test('cancelled stair placement cannot invoke the private placement after rotation completes',async()=>{
    const bot=new EventEmitter(),target=new Vec3(1,64,2),support=target.offset(0,-1,0);let releaseLook,placements=0;
    Object.assign(bot,{registry:mcData('1.21.4'),modes:{isOn:()=>false},output:'',game:{gameMode:'creative'},
        entity:{position:new Vec3(1,64,5)},inventory:{findInventoryItem:()=>({name:'oak_stairs'})},
        blockAt:pos=>pos.equals(support)?{name:'stone',position:support}:{name:'air',position:pos,getProperties:()=>({})},
        equip:()=>Promise.resolve(),look:()=>new Promise(resolve=>{releaseLook=resolve;}),
        _placeBlockWithOptions:()=>{placements++;return Promise.resolve();}});
    const agent={bot,clearBotLogs(){},requestInterrupt(){}};guardBotActions(bot);agent.actions=new ActionManager(agent);
    const pending=executeTool(agent,'placeBlockAt',{type:'oak_stairs',x:1,y:64,z:2,properties:{facing:'east',half:'bottom'}});
    while (!releaseLook) await new Promise(resolve=>setImmediate(resolve));
    await agent.actions.stop();assert.equal((await pending).status,'cancelled');
    releaseLook();await new Promise(resolve=>setImmediate(resolve));assert.equal(placements,0);
});


test('the private placement method rejects a late call from a cancelled owner',async()=>{
    const bot=new EventEmitter();let release,attempted;let placements=0;
    Object.assign(bot,{_placeBlockWithOptions:()=>{placements++;return Promise.resolve();}});
    const agent={bot,clearBotLogs(){},requestInterrupt(){}};guardBotActions(bot);agent.actions=new ActionManager(agent);
    const pending=agent.actions.runAction('stale-placement',async()=>{
        await new Promise(resolve=>{release=resolve;});
        try {await bot._placeBlockWithOptions();} catch (error) {attempted=error;}
    });
    while (!release) await new Promise(resolve=>setImmediate(resolve));
    await agent.actions.stop();await pending;release();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(placements,0);assert.equal(attempted?.code,'interrupted');
});

test('look rejects a late call from a cancelled owner',async()=>{
    const bot=new EventEmitter();let release,attempted,looks=0;
    bot.look=()=>{looks++;return Promise.resolve();};
    const agent={bot,clearBotLogs(){},requestInterrupt(){}};guardBotActions(bot);agent.actions=new ActionManager(agent);
    const pending=agent.actions.runAction('stale-look',async()=>{
        await new Promise(resolve=>{release=resolve;});
        try {await bot.look(1,0,false);} catch (error) {attempted=error;}
    });
    while (!release) await new Promise(resolve=>setImmediate(resolve));
    await agent.actions.stop();await pending;
    await agent.actions.runAction('new-look',()=>bot.look(2,0,true));
    release();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(looks,1);assert.equal(attempted?.code,'interrupted');
});


test('Mineflayer ignore-look placement sends its packet before yielding',async()=>{
    const require=createRequire(import.meta.url), inject=require('mineflayer/lib/plugins/generic_place');
    const writes=[];
    const bot={registry:mcData('1.21.4'),heldItem:{name:'oak_stairs'},inventory:{slots:[]},
        supportFeature:feature=>feature==='blockPlaceHasInsideBlock',_client:{write:(name,packet)=>writes.push({name,packet})},
        lookAt:()=>assert.fail('ignore-look placement must not await rotation')};
    inject(bot);
    const placement=bot._genericPlace({position:new Vec3(1,63,2)},new Vec3(0,1,0),{forceLook:'ignore',half:'bottom'});
    assert.equal(writes.length,1);assert.equal(writes[0].name,'block_place');
    await placement;
});
