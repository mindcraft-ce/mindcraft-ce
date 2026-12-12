import test from 'node:test';
import assert from 'node:assert/strict';
import mcData from 'minecraft-data';
import { Vec3 } from 'vec3';
import { executeTool, getToolDefinitions } from '../src/agent/commands/tool_registry.js';
import { TaskAgent } from '../src/agent/agents/task.js';
import { setSettings } from '../src/agent/settings.js';
import { placementMatches } from '../src/agent/library/skills.js';
import { otherHalf } from '../src/agent/commands/tools/stateful_place_block.js';
import { placedBlockName } from '../src/utils/mcdata.js';

test.beforeEach(() => setSettings({building_tools:true}));

function fixture({cheat = true, acknowledge = true} = {}) {
    let current = {name:'oak_stairs', getProperties:()=>({facing:'east', half:'bottom', shape:'straight'})};
    const sent = [];
    const bot = {registry:mcData('1.21.4'), modes:{isOn:()=>cheat}, blockAt:()=>current,
        chat:message=>{sent.push(message); if (acknowledge) current={name:'oak_stairs',getProperties:()=>({facing:'north',half:'bottom',shape:'straight'})};}};
    return {agent:{bot,actions:{runAction:async (_label,fn)=>await fn()}},sent,setBlock:value=>{current=value;}};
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

test('explicit state placement honors inventory restrictions and canonical names', async () => {
    const {agent,sent}=fixture();
    agent.bot.restrict_to_inventory=true;
    agent.bot.inventory={findInventoryItem:()=>null};
    const args={type:'minecraft:oak_stairs',x:1,y:64,z:2,properties:{facing:'north'}};
    const result=await executeTool(agent,'placeBlockAt',args);
    assert.equal(result.status,'blocked');
    assert.equal(result.code,'missing_item');
    assert.equal(sent.length,0);
    agent.bot.inventory.findInventoryItem=()=>({name:'oak_stairs'});
    assert.equal((await executeTool(agent,'placeBlockAt',args)).status,'ok');
    assert.deepEqual(sent,['/setblock 1 64 2 oak_stairs[facing=north]']);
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

for (const supportName of ['stone','chest']) test(`normal stairs on ${supportName} wait for rotation and verify facing`, async () => {
    let placed=false, sneaking=false; const calls=[], controls=[];
    const target=new Vec3(1,64,2), support=target.offset(0,-1,0);
    const bot={registry:mcData('1.21.4'),modes:{isOn:()=>false},output:'',game:{gameMode:'creative'},
        entity:{position:new Vec3(1,64,5)},inventory:{findInventoryItem:()=>({name:'oak_stairs'})},
        blockAt:pos=>pos.equals(support) ? {name:supportName,position:support} : pos.equals(target) && placed
            ? {name:'oak_stairs',position:target,getProperties:()=>({facing:'east',half:'bottom'})} : {name:'air',position:pos,getProperties:()=>({})},
        equip:async()=>{},look:(...args)=>Promise.resolve(calls.push(args)),
        getControlState:()=>sneaking,setControlState:(_name,value)=>{sneaking=value;controls.push(value);},waitForTicks:()=>Promise.resolve(),
        _placeBlockWithOptions:async (_block,_face,options)=>{assert.equal(options.forceLook,'ignore');assert.equal(sneaking,supportName==='chest');placed=true;await Promise.resolve();}};
    const agent={bot,actions:{runAction:async (_label,fn)=>await fn()}};
    const result=await executeTool(agent,'placeBlockAt',{type:'oak_stairs',x:1,y:64,z:2,properties:{facing:'east',half:'bottom'}});
    assert.equal(result.status,'ok');
    assert.deepEqual(calls,[[-Math.PI/2,0,false]]);
    assert.equal(sneaking,false);
    assert.deepEqual(controls,supportName==='chest' ? [true,false] : []);
});

test('terrain and mixed construction tasks retain inspection tools with terrain guidance', async () => {
    setSettings({building_tools:true,agent_max_steps:5, agent_max_tool_calls:20, max_tool_calls_per_response:12});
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

test('a block placed against a wall verifies as its wall variant', async () => {
    const data=mcData('1.21.4');
    for (const [item,wall] of [['torch','wall_torch'],['soul_torch','soul_wall_torch'],['redstone_torch','redstone_wall_torch'],
        ['oak_sign','oak_wall_sign'],['oak_hanging_sign','oak_wall_hanging_sign'],['white_banner','white_wall_banner'],
        ['skeleton_skull','skeleton_wall_skull'],['player_head','player_wall_head'],['tube_coral_fan','tube_coral_wall_fan']]) {
        assert.ok(data.blocksByName[wall],wall);
        assert.equal(placementMatches(wall,item),true,`${wall} for ${item}`);
        assert.equal(placementMatches(item,wall),false,`${item} for ${wall}`);
    }
    assert.equal(placementMatches('oak_sign','birch_sign'),false);
    assert.equal(placementMatches(undefined,'torch'),false);
    // Cheat mode turns a soul torch on a wall into soul_wall_torch with /setblock.
    let current={name:'air',getProperties:()=>({})};
    const bot={registry:data,modes:{isOn:()=>true},output:'',blockAt:()=>current,
        chat:message=>{assert.match(message,/soul_wall_torch\[facing=south\]/); current={name:'soul_wall_torch',getProperties:()=>({facing:'south'})};}};
    const result=await executeTool({bot,actions:{runAction:async (_label,fn)=>await fn()}},'placeBlockAt',{type:'soul_torch',x:1,y:64,z:2,placeOn:'north'});
    assert.equal(result.status,'ok',result.text);
});

test('an item that places a differently named block is accepted and verified by that block', async () => {
    const data=mcData('1.21.4');
    for (const item of ['redstone','string','wheat_seeds','beetroot_seeds','carrot','potato','melon_seeds','pumpkin_seeds',
        'torchflower_seeds','pitcher_pod','sweet_berries','cocoa_beans','glow_berries','water_bucket','lava_bucket','powder_snow_bucket']) {
        assert.ok(data.itemsByName[item],item);
        assert.ok(!data.blocksByName[item],item);
        assert.ok(data.blocksByName[placedBlockName(item)],`${item} -> ${placedBlockName(item)}`);
    }
    let current={name:'air',getProperties:()=>({})};
    const sent=[];
    const bot={registry:data,modes:{isOn:()=>true},output:'',blockAt:()=>current,
        chat:message=>{sent.push(message); current={name:message.split(' ').pop(),getProperties:()=>({})};}};
    const agent={bot,actions:{runAction:async (_label,fn)=>await fn()}};
    const result=await executeTool(agent,'placeBlockAt',{type:'redstone',x:1,y:64,z:2});
    assert.equal(result.status,'ok',result.text);
    assert.deepEqual(sent,['/setblock 1 64 2 redstone_wire']);
    current={name:'air',getProperties:()=>({})};
    assert.equal((await executeTool(agent,'placeBlockAt',{type:'string',x:1,y:64,z:2})).status,'ok');
    await assert.rejects(executeTool(agent,'placeBlockAt',{type:'not_a_block',x:1,y:64,z:2}),/Unknown block type: not_a_block/);
});

test('cheat placement restricted to the inventory looks for the item and sets the block', async () => {
    let current={name:'air',getProperties:()=>({})};
    const sent=[], looked=[];
    const bot={registry:mcData('1.21.11'),modes:{isOn:()=>true},output:'',restrict_to_inventory:true,blockAt:()=>current,
        inventory:{findInventoryItem:name=>(looked.push(name), ['redstone','water_bucket'].includes(name) ? {name} : null)},
        chat:message=>{sent.push(message); const [name,states='']=message.split(' ').pop().split('[');
            current={name,getProperties:()=>Object.fromEntries(states.replace(']','').split(',').filter(Boolean).map(s=>s.split('=')))};}};
    const agent={bot,actions:{runAction:async (_label,fn)=>await fn()}};
    for (const [args,command] of [
        [{type:'redstone'},'/setblock 1 64 2 redstone_wire'],
        [{type:'redstone_wire'},'/setblock 1 64 2 redstone_wire'],
        [{type:'water_bucket'},'/setblock 1 64 2 water'],
        [{type:'redstone_wire',properties:{power:'0'}},'/setblock 1 64 2 redstone_wire[power=0]']]) {
        current={name:'air',getProperties:()=>({})};
        sent.length=0; looked.length=0;
        const result=await executeTool(agent,'placeBlockAt',{x:1,y:64,z:2,...args});
        assert.equal(result.status,'ok',`${JSON.stringify(args)}: ${result.text} ${bot.output}`);
        assert.deepEqual(sent,[command]);
        assert.ok(looked.every(name=>name!=='redstone_wire' && name!=='water'),looked.join());
    }
    current={name:'air',getProperties:()=>({})};
    sent.length=0;
    const missing=await executeTool(agent,'placeBlockAt',{type:'string',x:1,y:64,z:2});
    assert.equal(missing.status,'failed');
    assert.deepEqual(sent,[]);
});

test('cheat placement with explicit states sets both halves of a door or bed', async () => {
    const data=mcData('1.21.4');
    const world=new Map(), sent=[];
    const parse=message=>{const [, x,y,z,spec]=message.split(' ');const [name,states='']=spec.split('[');
        return [`${x},${y},${z}`,{name,getProperties:()=>Object.fromEntries(states.replace(']','').split(',').filter(Boolean).map(s=>s.split('=')))}];};
    const bot={registry:data,modes:{isOn:()=>true},output:'',
        blockAt:({x,y,z})=>world.get(`${x},${y},${z}`)||{name:'air',getProperties:()=>({})},
        chat:message=>{sent.push(message);world.set(...parse(message));}};
    const agent={bot,actions:{runAction:async (_label,fn)=>await fn()}};
    const door=await executeTool(agent,'placeBlockAt',{type:'oak_door',x:1,y:64,z:2,properties:{facing:'east'}});
    assert.equal(door.status,'ok',door.text);
    assert.deepEqual(sent,['/setblock 1 64 2 oak_door[facing=east,half=lower]','/setblock 1 65 2 oak_door[facing=east,half=upper]']);
    sent.length=0;
    const bed=await executeTool(agent,'placeBlockAt',{type:'red_bed',x:5,y:64,z:5,properties:{facing:'east'}});
    assert.equal(bed.status,'ok',bed.text);
    assert.deepEqual(sent,['/setblock 5 64 5 red_bed[facing=east,part=foot]','/setblock 6 64 5 red_bed[facing=east,part=head]']);
    assert.deepEqual(otherHalf('oak_door',{half:'upper'},1,65,2).pos.toArray(),[1,64,2]);
    assert.deepEqual(otherHalf('red_bed',{part:'head',facing:'south'},5,64,6).pos.toArray(),[5,64,5]);
    assert.equal(otherHalf('oak_stairs',{facing:'east'},0,0,0),null);
    // A missing other half is not a verified placement.
    bot.chat=message=>{sent.push(message);if(!sent.some(m=>m!==message&&m.includes('oak_door')))world.set(...parse(message));};
    world.clear();sent.length=0;
    const half=await executeTool(agent,'placeBlockAt',{type:'oak_door',x:1,y:64,z:2,properties:{facing:'east'}});
    assert.equal(half.status,'failed');assert.match(half.text,/other half/);
    // An other half with the wrong states (an old door facing west) is not verified either.
    bot.chat=message=>{sent.push(message);const [key,block]=parse(message);
        world.set(key,key==='1,65,2'?{name:'oak_door',getProperties:()=>({facing:'west',half:'upper'})}:block);};
    world.clear();sent.length=0;
    const wrong=await executeTool(agent,'placeBlockAt',{type:'oak_door',x:1,y:64,z:2,properties:{facing:'east'}});
    assert.equal(wrong.status,'failed');assert.match(wrong.text,/other half.*west/);
});

// A world of explicit blocks on a 1.21.11 registry: /setblock writes into it,
// and a cell in `unloaded` has no chunk.
function doorWorld({cheat=true}={}) {
    const world=new Map(), sent=[], unloaded=new Set();
    const at=(name,properties={})=>({name,getProperties:()=>properties});
    const parse=message=>{const [, x,y,z,spec]=message.split(' ');const [name,states='']=spec.split('[');
        return [`${x},${y},${z}`,at(name,Object.fromEntries(states.replace(']','').split(',').filter(Boolean).map(s=>s.split('='))))];};
    const bot={registry:mcData('1.21.11'),modes:{isOn:()=>cheat},output:'',
        blockAt:({x,y,z})=>unloaded.has(`${x},${y},${z}`) ? null : world.get(`${x},${y},${z}`)||at('air'),
        chat:message=>{sent.push(message);world.set(...parse(message));}};
    return {agent:{bot,actions:{runAction:async (_label,fn)=>await fn()}},world,sent,unloaded,at};
}

test('a lone door or bed half at the target is not an existing placement', async () => {
    const {agent,world,sent,at}=doorWorld();
    world.set('1,64,2',at('oak_door',{facing:'east',half:'lower',hinge:'left',open:false,powered:false}));
    const door=await executeTool(agent,'placeBlockAt',{type:'oak_door',x:1,y:64,z:2,properties:{facing:'east'}});
    assert.equal(door.status,'ok',door.text);
    assert.doesNotMatch(door.text,/Already matches/);
    assert.deepEqual(sent,['/setblock 1 64 2 oak_door[facing=east,half=lower]','/setblock 1 65 2 oak_door[facing=east,half=upper]']);
    sent.length=0;
    world.set('5,64,5',at('red_bed',{facing:'east',part:'foot',occupied:false}));
    const bed=await executeTool(agent,'placeBlockAt',{type:'red_bed',x:5,y:64,z:5,properties:{facing:'east',part:'foot'}});
    assert.equal(bed.status,'ok',bed.text);
    assert.deepEqual(sent,['/setblock 5 64 5 red_bed[facing=east,part=foot]','/setblock 6 64 5 red_bed[facing=east,part=head]']);
});

test('a whole door already standing matches without commands, with or without explicit states', async () => {
    const {agent,world,sent,at}=doorWorld();
    const states={facing:'east',hinge:'left',open:false,powered:false};
    world.set('1,64,2',at('oak_door',{...states,half:'lower'}));
    world.set('1,65,2',at('oak_door',{...states,half:'upper'}));
    for (const properties of [{facing:'east'},{}]) {
        const result=await executeTool(agent,'placeBlockAt',{type:'oak_door',x:1,y:64,z:2,properties});
        assert.equal(result.status,'ok',result.text);
        assert.match(result.text,/Already matches/);
    }
    assert.deepEqual(sent,[]);
});

test('a door or bed whose other half is in an unloaded chunk sends no command', async () => {
    for (const lowerPresent of [true,false]) {
        const {agent,world,sent,unloaded,at}=doorWorld();
        if (lowerPresent) world.set('1,64,2',at('oak_door',{facing:'east',half:'lower'}));
        unloaded.add('1,65,2');
        const door=await executeTool(agent,'placeBlockAt',{type:'oak_door',x:1,y:64,z:2,properties:{facing:'east'}});
        assert.equal(door.status,'failed',door.text);
        assert.equal(door.code,'unloaded');
        assert.match(door.text,/1, 65, 2/);
        assert.deepEqual(sent,[]);
    }
    const {agent,sent,unloaded}=doorWorld();
    unloaded.add('16,64,5');
    const bed=await executeTool(agent,'placeBlockAt',{type:'red_bed',x:15,y:64,z:5,properties:{facing:'east'}});
    assert.equal(bed.code,'unloaded');
    assert.deepEqual(sent,[]);
});

test('inspectBlocks accepts a namespaced block type like placeBlockAt does', async () => {
    const {agent}=fixture();
    const batch=JSON.parse(await executeTool(agent,'inspectBlocks',{x:1,y:64,z:2,radius:0,type:'minecraft:oak_stairs'}));
    assert.equal(batch.total,1);
    await assert.rejects(executeTool(agent,'inspectBlocks',{x:1,y:64,z:2,radius:0,type:'oak stairs'}),/exact block type/);
});
