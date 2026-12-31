import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskAgent } from '../src/agent/agents/task.js';
import { AgentSystem } from '../src/agent/agents/system.js';
import { getCommand } from '../src/agent/commands/index.js';
import { setSettings } from '../src/agent/settings.js';

function setupAgent(t, promptMethod, promptFn, { bot, settings = {} } = {}) {
    setSettings({agent_max_steps:10,agent_max_tool_calls:20,max_tool_calls_per_response:10,tool_narration:'none',allow_insecure_coding:false,...settings});
    const stats=getCommand('!stats'),original=stats.perform;
    t.after(()=>{stats.perform=original;});
    const recorded=[];
    const agent={
        name:'TestBot', ...(bot ? {bot} : {}),
        history:{add:(role,text)=>{recorded.push({role,text});return Promise.resolve();},save:()=>Promise.resolve()},
        routeResponse:()=>Promise.resolve(),
        prompter:{profile:{tool_narration:'none'},[promptMethod]:promptFn},
    };
    return {agent,stats,recorded};
}

test('conversation loop warns once then stops a model repeating the same call and result', async t => {
    const histories=[];
    let requests=0;
    const {agent,stats}=setupAgent(t,'promptTools',history=>{
        requests++;
        histories.push(structuredClone(history));
        return Promise.resolve(['',[{id:`status-${requests}`,name:'stats',arguments:{}}]]);
    });
    stats.perform=()=>'Same status.';
    const result=await new TaskAgent(agent).runLoop([{role:'user',content:'Check status'}],null,true,()=>false,10);
    assert.equal(requests,5);
    assert.equal(result.usedTool,true);
    assert.equal(result.work_done,false);
    assert.equal(result.blocked,true);
    assert.equal(result.stalled,true);
    assert.equal(result.stallKind,'repeat');
    assert.match(result.chat_response,/stuck repeating the same step/i);
    assert.ok(histories[0].every(turn=>!/repeated the same tool call/.test(turn.content||'')));
    assert.match(histories[3].at(-1).content,/repeated the same tool call/);
    assert.equal(histories[3].filter(turn=>/repeated the same tool call/.test(turn.content||'')).length,1);
});

test('inventory progress resets the repetition guard', async t => {
    const histories=[];
    let requests=0,ore=0;
    const {agent,stats}=setupAgent(t,'promptTools',history=>{
        requests++;
        histories.push(structuredClone(history));
        return requests<=6
            ?Promise.resolve(['',[{id:`mine-${requests}`,name:'stats',arguments:{}}]])
            :Promise.resolve(['Gathered the ore.',[]]);
    },{bot:{inventory:{items:()=>[{name:'raw_iron',count:ore}]}}});
    stats.perform=()=>{ore++;return 'Gathered one.';};
    const result=await new TaskAgent(agent).runLoop([{role:'user',content:'Mine iron'}],null,true,()=>false,10);
    assert.equal(requests,7);
    assert.equal(result.work_done,true);
    assert.equal(result.chat_response,'Gathered the ore.');
    assert.ok(histories.every(history=>history.every(turn=>!/repeated the same tool call/.test(turn.content||''))));
});

test('task loop returns blocked when the model keeps repeating the same call', async t => {
    const histories=[];
    let requests=0;
    const {agent,stats}=setupAgent(t,'requestTools',(history)=>{
        requests++;
        histories.push(structuredClone(history));
        return Promise.resolve(['',[{id:`status-${requests}`,name:'stats',arguments:{}}]]);
    });
    stats.perform=()=>'Same status.';
    const result=await new TaskAgent(agent).runLoop([{role:'user',content:'Check status'}],'Use tools.',false,()=>false,10);
    assert.equal(requests,5);
    assert.equal(result.work_done,false);
    assert.equal(result.blocked,true);
    assert.ok(histories.some(history=>history.some(turn=>/repeated the same tool call/.test(turn.content||''))));
});

test('a job whose call keeps failing in the same words is ended, though the bot stands on another block each time', async t => {
    let requests=0;
    const position={x:0.5,y:64,z:0.5};
    const {agent}=setupAgent(t,'requestTools',()=>{
        requests++;
        position.x+=1;
        return Promise.resolve(['',[{id:`dig-${requests}`,name:'digDown',arguments:{distance:3}}]]);
    },{bot:{inventory:{items:()=>[]},entity:{position}}});
    const command=getCommand('!digDown'),original=command.perform;
    t.after(()=>{command.perform=original;});
    command.perform=()=>'Error: lava is under this block.';
    const result=await new TaskAgent(agent).runLoop([{role:'user',content:'Dig down'}],'Use tools.',false,()=>false,10);
    assert.equal(requests,3);
    assert.equal(result.blocked,true);
    assert.equal(result.stallKind,'repeat');
    assert.match(result.chat_response,/stuck repeating the same step/i);
});

test('conversation loop detects a repeating call cycle even when results differ', async t => {
    const histories=[];
    let requests=0,status=0;
    const {agent,stats}=setupAgent(t,'promptTools',history=>{
        requests++;
        histories.push(structuredClone(history));
        return Promise.resolve(['',[{id:`status-${requests}`,name:'stats',arguments:{}}]]);
    });
    stats.perform=()=>`Status ${++status}.`;
    const result=await new TaskAgent(agent).runLoop([{role:'user',content:'Check status'}],null,true,()=>false,20);
    assert.equal(requests,8);
    assert.equal(result.work_done,false);
    assert.equal(result.blocked,true);
    assert.match(result.chat_response,/stuck repeating the same step/i);
    assert.ok(histories.some(history=>history.some(turn=>/repeating the same sequence/.test(turn.content||''))));
});

test('system reports stalled results to the caller callback', async t => {
    setSettings({agent_max_steps:10,agent_max_tool_calls:20,max_tool_calls_per_response:10,tool_narration:'none',allow_insecure_coding:false});
    const stats=getCommand('!stats'),original=stats.perform;
    t.after(()=>{stats.perform=original;});
    stats.perform=()=> 'Same status.';
    const said=[];
    const agent={
        name:'TestBot',
        history:{getHistory:()=>[{role:'user',content:'Work'}],add:()=>Promise.resolve(),save:()=>Promise.resolve()},
        routeResponse:(source,text)=>{said.push([source,text]);return Promise.resolve();},
        prompter:{use_brain:false,profile:{tool_narration:'none'},promptTools:()=>Promise.resolve(['',[{id:'status',name:'stats',arguments:{}}]])},
    };
    const system=new AgentSystem(agent);
    let outcome=null;
    const used=await system.handleMessage('system','Keep working',()=>false,10,result=>{outcome=result;});
    assert.equal(used,true);
    assert.equal(outcome.stalled,true);
    assert.equal(outcome.stallKind,'repeat');
    assert.equal(outcome.progressed,false);
    assert.deepEqual(said,[], 'self-prompt stalls do not spam chat');

    const playerOutcome=await system.handleMessage('Player','Check status',()=>false,10);
    assert.equal(playerOutcome,true);
    assert.ok(said.some(([source,text])=>source==='Player'&&/stuck repeating the same step/i.test(text)));
});

test('system reports provider failures to the caller callback', async t => {
    setSettings({agent_max_steps:10,agent_max_tool_calls:20,max_tool_calls_per_response:10,tool_narration:'none',allow_insecure_coding:false});
    const agent={
        name:'TestBot',
        history:{getHistory:()=>[{role:'user',content:'Work'}],add:()=>Promise.resolve(),save:()=>Promise.resolve()},
        routeResponse:()=>Promise.resolve(),
        prompter:{use_brain:false,profile:{tool_narration:'none'},promptTools:()=>Promise.reject(new Error('gateway down'))},
    };
    const system=new AgentSystem(agent);
    let outcome=null;
    const used=await system.handleMessage('system','Keep working',()=>false,10,result=>{outcome=result;});
    assert.equal(used,false);
    assert.equal(outcome.failed,true);
    assert.equal(outcome.cancelled,false);
    assert.equal(outcome.error,'gateway down');
});

test('conversation loop warns then stops calls that make no state progress', async t => {
    const histories=[];
    let requests=0;
    const {agent}=setupAgent(t,'promptTools',history=>{
        requests++;
        histories.push(structuredClone(history));
        return Promise.resolve(['',[{id:`move-${requests}`,name:'goToCoordinates',arguments:{x:requests,y:25,z:10,closeness:1}}]]);
    },{settings:{agent_max_steps:25,agent_max_tool_calls:30}});
    const command=getCommand('!goToCoordinates'),original=command.perform;
    t.after(()=>{command.perform=original;});
    command.perform=(_agent,x)=>`Moved to ${x}.`;
    const result=await new TaskAgent(agent).runLoop([{role:'user',content:'Keep moving'}],null,true,()=>false,25);
    assert.equal(requests,20);
    assert.equal(result.work_done,false);
    assert.equal(result.blocked,true);
    assert.equal(result.stalled,true);
    assert.equal(result.stallKind,'no_progress');
    assert.match(result.chat_response,/not making progress/i);
    assert.ok(histories.some(history=>history.some(turn=>/several tool calls without making progress/.test(turn.content||''))));
});

test('a stalled call stops the rest of its tool batch', async t => {
    const calls=[];
    let requests=0;
    const {agent,stats}=setupAgent(t,'promptTools',()=> {
        requests++;
        return Promise.resolve(['', [
            {id:`a-${requests}`,name:'stats',arguments:{}},
            {id:`b-${requests}`,name:'stats',arguments:{}},
            {id:`c-${requests}`,name:'stats',arguments:{}},
        ]]);
    });
    stats.perform=()=>{calls.push('stats');return 'Same status.';};
    const result=await new TaskAgent(agent).runLoop([{role:'user',content:'Check status'}],null,true,()=>false,10);
    assert.equal(result.stalled,true);
    assert.equal(requests,2);
    assert.equal(calls.length,5, 'only calls up to the stall in the second batch should execute');
});

test('a tool that breaks off with an error did not do anything', async t => {
    const {agent,stats}=setupAgent(t,'promptTools',history=>Promise.resolve(history.at(-1).role==='tool'?['That went wrong.',[]]:['',[{id:'a',name:'stats',arguments:{}}]]));
    stats.perform=()=>{throw new Error('no bot');};
    const result=await new TaskAgent(agent).runLoop([{role:'user',content:'Check status'}],null,true,()=>false,10);
    assert.equal(result.usedTool,false);
});
