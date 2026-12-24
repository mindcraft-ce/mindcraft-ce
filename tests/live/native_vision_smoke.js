// Opt-in live integration: uses Minecraft and, with --model, a real paid API request.
// Run from a directory containing keys.json, or supply QWEN_API_KEY in the environment.
import assert from 'node:assert/strict';
import path from 'node:path';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import mineflayer from 'mineflayer';
import pf from 'mineflayer-pathfinder';
import { setSettings } from '../../src/agent/settings.js';
import { executeTool } from '../../src/agent/commands/tool_registry.js';
import { ActionManager } from '../../src/agent/action_manager.js';
import { runAlone } from '../../src/agent/framework/index.js';
import { vision } from '../../src/agent/vision/index.js';
import { Qwen } from '../../src/models/qwen.js';
import { Prompter } from '../../src/models/prompter.js';

const option = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
const bot = mineflayer.createBot({host:option('host') || '127.0.0.1',port:Number(option('port') || 55916),
    username:option('username') || 'VisionSmoke',auth:option('auth') || 'offline',version:option('version') || '1.21.4'});
const timeout = setTimeout(() => { console.error(JSON.stringify({status:'failed',reason:'live smoke timed out'}));process.exit(1); },180000);
const report = (step,details) => console.log(JSON.stringify({step,...details}));
try {
    await once(bot,'spawn');
    bot.loadPlugin(pf.pathfinder);
    bot.output='';
    bot.modes={isOn:() => false};
    setSettings({allow_vision:true,native_vision:true,building_tools:true,agent_max_steps:5});
    const agent={name:bot.username,bot,prompter:{profile:{native_vision:true,building_tools:true}},clearBotLogs(){},requestInterrupt(){}};
    agent.actions=new ActionManager(agent);
    await bot.waitForChunksToLoad();
    await pause(1000);
    report('minecraft',{status:'passed',version:bot.version,auth:option('auth') || 'offline'});
    const pos=bot.entity.position.floored();
    const block=JSON.parse(await executeTool(agent,'inspectBlock',{x:pos.x,y:pos.y-1,z:pos.z}));
    assert.equal(block.loaded,true);
    const building=JSON.parse(await executeTool(agent,'inspectBuilding',{minX:pos.x-1,minY:pos.y-1,minZ:pos.z-1,maxX:pos.x+1,maxY:pos.y+2,maxZ:pos.z+1}));
    assert.ok(building.layers.length);
    report('building_inspection',{status:'passed',floor:block.name,layers:building.layers.length});
    // Walk only to an already loaded, empty neighboring cell on full solid ground.
    const destination=[pos.offset(1,0,0),pos.offset(-1,0,0),pos.offset(0,0,1),pos.offset(0,0,-1)].find(p => {
        const foot=bot.blockAt(p),head=bot.blockAt(p.offset(0,1,0)),floor=bot.blockAt(p.offset(0,-1,0));
        return foot?.boundingBox === 'empty' && head?.boundingBox === 'empty' && floor?.boundingBox === 'block';
    });
    if (destination) {
        const result=await executeTool(agent,'walkToCoordinates',{x:destination.x,y:destination.y,z:destination.z,timeoutMs:15000});
        assert.equal(result.status,'ok',result.text);
        report('physical_walk',{status:'passed'});
    } else report('physical_walk',{status:'skipped',reason:'no safe neighboring cell'});
    // The vision module makes the camera, as it does for an agent: at once, the bot being in the world.
    runAlone(vision,agent);
    const shot=await executeTool(agent,'observePosition',{});
    assert.equal(shot.status,'ok',shot.text);
    const data=await readFile(shot.attachments[0].path);
    const digest=createHash('sha256').update(data).digest('hex');
    report('native_screenshot',{status:'passed',bytes:data.length,sha256:digest,width:shot.metadata.width,height:shot.metadata.height});
    if (option('model')) {
        const model=new Qwen(option('model'),option('url'),{max_tokens:512});
        model.capabilities={tool_image_input:true};
        // Observe the final SDK pack, then pass that exact pack to the real API.
        const create=model.openai.chat.completions.create.bind(model.openai.chat.completions);
        let imageVerified=false;
        model.openai.chat.completions.create=(pack,options) => {
            const tool=pack.messages.find(m => m.role === 'tool' && m.tool_call_id === 'live-image');
            const url=tool?.content?.find?.(part => part.type === 'image_url')?.image_url?.url;
            assert.ok(url?.startsWith('data:image/jpeg;base64,'));
            const bytes=Buffer.from(url.split(',')[1],'base64');
            assert.equal(createHash('sha256').update(bytes).digest('hex'),digest);
            imageVerified=true;
            report('outbound_request',{model:pack.model,role:tool.role,tool_call_id:tool.tool_call_id,imageParts:1,imageBytes:bytes.length,sha256:digest,stream:pack.stream});
            return create(pack,options);
        };
        // Exercise the real Prompter path rather than invoking serialization with synthetic settings.
        const prompter=Object.create(Prompter.prototype);
        Object.assign(prompter,{agent:{bot:{}},cancelEpoch:0,roleEpochs:new Map(),profile:{native_vision:true,building_tools:true},chat_model:model,
            pendingControllers:new Set(),checkCooldown:() => Promise.resolve(),_saveLog:() => Promise.resolve(),
            usage:{run:(_role,fn) => fn()}});
        const history=[{role:'user',content:'Describe only what you can see in the Minecraft screenshot. Mention colors and nearby blocks. Do not call tools.'},
            {role:'assistant',content:'',tool_calls:[{id:'live-image',type:'function',function:{name:'observePosition',arguments:'{}'}}]},
            {role:'tool',name:'observePosition',tool_call_id:'live-image',content:shot.text,attachments:shot.attachments}];
        const [text]=await prompter.requestTools(history,'Describe the supplied image briefly and accurately.',[],null,model,'conversation');
        assert.equal(imageVerified,true);
        assert.ok(text?.length);
        report('real_image_api',{status:'passed',model:option('model'),responseCharacters:text.length,response:text.slice(0,1500),separateVisionFallback:false});
    } else report('real_image_api',{status:'skipped',reason:'supply --model to make a paid real image request'});
} catch (error) {
    // Provider errors can contain headers or request data. Report only a status and error class.
    console.error(JSON.stringify({status:'failed',error:error.name,code:error.code,statusCode:error.status,
        causeCode:error.cause?.code,reason:error.message === 'Connection error.' ? 'Connection error.' : 'unclassified'}));
    process.exitCode=1;
} finally {
    clearTimeout(timeout);
    bot.quit();
    // Viewer workers have no complete public teardown; this is an isolated CLI smoke process.
    setTimeout(() => process.exit(process.exitCode || 0),500);
}
