import test from 'node:test';
import assert from 'node:assert/strict';
import { getToolDefinitions, executeTool } from '../src/agent/commands/tool_registry.js';
import { getCommands, isCommandHidden } from '../src/agent/commands/index.js';
import PlaceBlockAt from '../src/agent/commands/tools/placeBlockAt.js';
import ExecuteCode from '../src/agent/commands/tools/executeCode.js';
import GenerateAugment from '../src/agent/commands/tools/generateAugment.js';
import SearchSkills from '../src/agent/commands/tools/searchSkills.js';
import { setSettings } from '../src/agent/settings.js';
import { sendToolRequest } from '../src/models/_tool_request.js';
import { visionSettings } from '../src/agent/vision/vision_settings.js';
import { withVision } from './helpers/vision.js';

// With both switches off, commands and the original extra tools keep the
// definitions they had before native vision and building tools existed.
function baselineDefinitions(agent, allowCode) {
    const blocked = new Set((agent.blocked_actions || []).map(n => n.replace(/^!/, '')));
    const code = new Set(['newAction', 'executeCode', 'generateAugment']);
    const enabled = name => (allowCode || !code.has(name)) &&
        (['stop', 'stats', 'inventory', 'goal'].includes(name) || !blocked.has(name));
    const types = {int:'integer', float:'number', BlockName:'string', ItemName:'string', BlockOrItemName:'string'};
    const result = getCommands(agent).filter(c => enabled(c.name.slice(1)) && !isCommandHidden(agent, c.name.slice(1))).map(c => ({
        type:'function', function:{name:c.name.slice(1),description:c.description,parameters:{type:'object',
            properties:Object.fromEntries(Object.entries(c.params || {}).map(([k,p]) => [k,{type:types[p.type] || p.type,description:p.description}])),
            required:Object.keys(c.params || {}).filter(k => !c.params[k].optional),additionalProperties:false}},
    }));
    for (const tool of [new PlaceBlockAt(),new ExecuteCode(),new GenerateAugment(),new SearchSkills()]) {
        if (!enabled(tool.name)) continue;
        result.push({type:'function',function:{name:tool.name,description:tool.description,parameters:{type:'object',
            properties:Object.fromEntries(tool.parameters.map(p => [p.name,{type:p.type,description:p.description}])),
            required:tool.parameters.filter(p => p.is_required).map(p => p.name),additionalProperties:false}}});
    }
    return result;
}

test('disabled features preserve every original tool name, description and schema', () => {
    for (const allowCode of [false,true]) for (const blocked_actions of [[],['!placeBlockAt','!goToCoordinates','!inventory']]) {
        setSettings({allow_insecure_coding:allowCode,allow_vision:true,native_vision:false,building_tools:false});
        const agent = withVision({prompter:{profile:{}},blocked_actions});
        assert.ok(getToolDefinitions(agent).some(t => t.function.name === 'lookAtPlayer'), 'the look commands among them');
        assert.deepEqual(getToolDefinitions(agent),baselineDefinitions(agent,allowCode));
    }
});

for (const nativeVision of [false,true]) for (const buildingTools of [false,true]) {
    test(`independent feature switches: vision=${nativeVision}, building=${buildingTools}`, async () => {
        setSettings({allow_vision:true,native_vision:nativeVision,building_tools:buildingTools});
        const definitions = getToolDefinitions(withVision());
        const names = definitions.map(t => t.function.name);
        for (const name of ['observePosition','observeFrom','observePlayer']) assert.equal(names.includes(name),nativeVision);
        for (const name of ['inspectBlock','inspectBlocks','inspectBuilding','walkToCoordinates']) assert.equal(names.includes(name),buildingTools);
        assert.equal(names.includes('lookAtPlayer'),!nativeVision);
        assert.equal(names.includes('lookAtPosition'),!nativeVision);
        assert.equal(Boolean(definitions.find(t => t.function.name === 'placeBlockAt').function.parameters.properties.properties),buildingTools);
        if (!buildingTools) await assert.rejects(executeTool({},'inspectBlock',{x:0,y:0,z:0}),/not found or disabled/);
        if (!nativeVision) await assert.rejects(executeTool({},'observePosition',{}),/not found or disabled/);
        assert.equal(new Set(names).size,names.length);
    });
}

test('building profile overrides are independent of vision permission', () => {
    setSettings({allow_vision:false,native_vision:true,building_tools:true});
    const names = profile => getToolDefinitions({prompter:{profile}}).map(t => t.function.name);
    assert.ok(names({}).includes('inspectBuilding'));
    assert.ok(!names({building_tools:false}).includes('inspectBuilding'));
    assert.ok(!names({native_vision:true}).includes('observePosition'));
    setSettings({building_tools:false});
    assert.ok(names({building_tools:true}).includes('walkToCoordinates'));
});

test('legacy placement executes the original skill and preserves its result without state verification', async () => {
    setSettings({building_tools:false});
    const calls=[];
    const bot={modes:{isOn:() => true},chat:text => calls.push(text),registry:{blocksByName:{}}};
    const agent={bot,actions:{runAction:async (label,fn) => {calls.push(label);return await fn();}}};
    // Upstream cheat placement returns a boolean without requiring registry state.
    const result = await executeTool(agent,'placeBlockAt',{type:'stone',x:1,y:2,z:3});
    assert.equal(result,true);
    assert.deepEqual(calls,['action:placeBlockAt','/setblock 1 2 3 stone']);
    await assert.rejects(executeTool(agent,'placeBlockAt',{type:'stone',x:1,y:2,z:3,properties:{}}),/Unknown argument/);
});

test('default model request and response keep the existing wire contract', async () => {
    const history=[{role:'user',content:'hello'},{role:'assistant',content:'',tool_calls:[{id:'s',type:'function',function:{name:'stats',arguments:'{}'}}]},
        {role:'tool',name:'stats',tool_call_id:'s',content:'ok'}];
    const tools=[{type:'function',function:{name:'stats',description:'stats',parameters:{type:'object',properties:{}}}}];
    const calls=[];
    const provider={constructor:{prefix:'qwen'},model_name:'test',params:{temperature:0.3},openai:{chat:{completions:{create:pack => {
        calls.push(pack);return Promise.resolve({choices:[{message:{content:'done',reasoning_content:'thinking',tool_calls:[{id:'a',function:{name:'stats',arguments:'{}'}}]}}]});
    }}}}};
    const original=structuredClone(history);
    const [,response]=await sendToolRequest(provider,history,'system',tools);
    assert.deepEqual(calls[0],{temperature:0.3,model:'test',messages:[{role:'system',content:'system'},...original],stream:false,tools});
    assert.equal(response[0].reasoning_content,undefined);
    assert.deepEqual(history,original);
});
