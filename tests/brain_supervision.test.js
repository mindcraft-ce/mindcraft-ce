import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtempSync,readFileSync,rmSync,readdirSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {AgentSystem} from '../src/agent/agents/system.js';
import {History} from '../src/agent/history.js';
import {Goals} from '../src/agent/goals/goals.js';
import {getCommand} from '../src/agent/commands/index.js';
import {setSettings} from '../src/agent/settings.js';
import {ActionManager} from '../src/agent/action_manager.js';
import {kernelOf,runAlone} from '../src/agent/framework/index.js';
import {selfPrompting} from '../src/agent/self_prompting/index.js';
import {Replay} from '../src/models/replay.js';
import {sendToolRequest} from '../src/models/_tool_request.js';
import {writeFileSync} from 'node:fs';

const call=(name,args={})=>({id:`${name}-call`,name,arguments:args});
const turn=(...calls)=>['',calls];
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function setup(t,brain=[],task=[]) {
    setSettings({agent_max_steps:8,agent_max_tool_calls:10,max_messages:100,host:'local',port:1,tool_narration:'none'});
    let brainCalls=0,taskCalls=0,stops=0;
    const said=[],saved=[],history=[];
    const agent={name:'TestBot',bot:Object.assign(new EventEmitter(),{worldIdentity:'world-a',game:{dimension:'overworld'},inventory:{items:()=>[]}}),
        blocked_actions:[],
        actions:{stop:()=>{stops++;return Promise.resolve();},currentActionLabel:''},
        history:{getHistory:()=>structuredClone(history),add:(name,content)=>{history.push({role:name==='system'?'system':'assistant',content});return Promise.resolve();},save:()=>{saved.push(1);return Promise.resolve();}},
        routeResponse:(source,text)=>{said.push([source,text]);return Promise.resolve();},
        prompter:{use_brain:true,profile:{use_rp_agent:false,tool_narration:'none'},replaceStrings:prompt=>Promise.resolve(prompt),
            handleRequest:()=>{const value=brain[brainCalls++];if(!value) return Promise.reject(new Error('Unexpected Brain request'));return Promise.resolve(value);},
            requestTools:()=>{const value=task[taskCalls++];if(!value) return Promise.reject(new Error('Unexpected Task request'));return Promise.resolve(value);},
            selectTaskModel:()=>null},
    };
    const system=new AgentSystem(agent);agent.agentSystem=system;
    t.after(()=>system.cancelTask());
    return {system,agent,said,saved,history,counts:()=>({brainCalls,taskCalls,stops})};
}
test('native Brain assigns a concrete task and Task explicitly hands completion back',async t=>{
    const {system,counts}=setup(t,[turn(call('directTask',{objective:'Check status',briefing:'Use stats'}))],[turn(call('taskDone',{summary:'Status checked'}))]);
    await system.handleMessage('Player','Check status');await system.activeTask;
    assert.equal(system.lastDirective.outcome,'done');assert.equal(system.currentDirective,null);
    assert.deepEqual(counts(),{brainCalls:1,taskCalls:1,stops:0});
    assert.equal(system.brain.message_history.at(-1).role,'tool');
});
test('goal bookkeeping continues to a task handoff rather than silently leaving the bot idle',async t=>{
    const {system,counts}=setup(t,[turn(call('addGoal',{name:'logs',item:'oak_log',count:3})),turn(call('directTask',{objective:'Gather three logs'}))],
        [turn(call('taskDone',{summary:'Gathered logs'}))]);
    await system.handleMessage('Player','Gather wood');await system.activeTask;
    assert.equal(counts().brainCalls,2);assert.equal(system.lastDirective.objective,'Gather three logs');
});
test('taskDone does not imply an inventory goal is fulfilled without the required items',async t=>{
    const {system}=setup(t);
    const goal=system.brain.goals.addGoal('logs','get wood',1,[],{item:'oak_log',count:5});
    await assert.rejects(system.apply(call('completeGoal',{name:goal.id}),'Player'),/inventory has 0/);
    assert.equal(goal.status,'active');
});
test('unknown tool categories are rejected before starting a Task',async t=>{
    const {system}=setup(t);
    await assert.rejects(system.startDirective({objective:'Gather wood',tools:['mine','craft']},'Player'),/exact available names/);
    assert.equal(system.activeTask,null);
});
test('Brain corrects malformed supervision calls boundedly and reports a final blocker',async t=>{
    const {system,said,counts}=setup(t,[turn(call('directTask',{objective:42})),turn(call('directTask',{objective:42})),turn(call('directTask',{objective:42}))]);
    await system.handleMessage('Player','Get wood');
    assert.equal(counts().brainCalls,3);assert.equal(system.activeTask,null);assert.match(said.at(-1)[1],/couldn't work out/);
    assert.ok(!said.at(-1)[1].includes('directTask'));
});
test('a plain stop cancels immediately without invoking the Brain or an optional decision model',async t=>{
    const {system,agent,counts,said}=setup(t);
    agent.decisions={enabled:true,triage:()=>{throw new Error('Stop must bypass classification');}};
    await system.handleMessage('Player','stop');assert.equal(counts().brainCalls,0);assert.equal(counts().stops,1);assert.equal(said[0][1],'Stopped.');
});
test('a follow that was stopped is not taken up again when the bot is idle',async t=>{
    // What a player says, and what the Brain does in answer to a longer message.
    const ways={plain:['stop',[]],'the Brain':['Never mind that now, thanks.',[turn(call('stopTask'),call('say',{message:'Stopped.'}))]],
        'a new job':['Mine iron instead',[turn(call('directTask',{objective:'Mine iron',replace:true}))]]};
    for(const [way,[message,brain]] of Object.entries(ways)) {
        const {system,agent,said}=setup(t,brain,[turn(call('taskDone',{summary:'Mined'}))]);
        Object.assign(agent,{clearBotLogs:()=>{},requestInterrupt:()=>{}});agent.actions=new ActionManager(agent);
        agent.self_prompter={handleUserPromptedCmd:()=>{},isActive:()=>false};
        let follows=0;
        system.task.performTask=()=>agent.actions.runAction('action:followPlayer',()=>{follows++;return new Promise(()=>{});},{resume:true}).then(()=>({work_done:false}));
        await system.startDirective({objective:'Follow the player'},'Player');await settle();assert.equal(follows,1);
        delete system.task.performTask;
        await system.handleMessage('Player',message);await system.activeTask;
        agent.actions.resumeAction();await settle();
        assert.equal(follows,1,`stopped by ${way}`);
        if(way!=='a new job') assert.deepEqual(said.map(s=>s[1]),['Stopped.']);
    }
});
test('a plain stop ends a goal the bot prompts itself with, active or waiting',async t=>{
    for(const waits of [false,true]) {
        const {system,agent,counts}=setup(t);agent.prompter.use_brain=false;
        agent.prompter.promptTools=()=>new Promise(()=>{});
        agent.handleMessage=(source,message,max,onResult)=>system.handleMessage(source,message,()=>false,8,onResult);
        const goal=runAlone(selfPrompting,agent);t.after(()=>kernelOf(agent)?.dispose());
        if(waits) goal.setPromptPaused('build a house');else goal.start('build a house');
        await settle();assert.equal(goal.isStopped(),false);
        // What a restart would find: the goal as it is when the history is saved.
        const saved=[];agent.history.save=()=>{saved.push({goalStopped:goal.isStopped(),halted:counts().stops});return Promise.resolve();};
        await system.handleMessage('Player','stop');
        assert.equal(goal.isStopped(),true);assert.equal(counts().stops,1);
        assert.deepEqual(saved,[{goalStopped:true,halted:0}],'saved as ended, before the halt, which can take a while');
    }
});
test('a stop that cannot be saved still halts the bot and is answered',async t=>{
    const {system,agent,said,counts}=setup(t);t.mock.method(console,'warn',()=>{});
    agent.history.save=()=>Promise.reject(new Error('disk full'));
    await system.handleMessage('Player','stop');
    assert.equal(counts().stops,1);assert.deepEqual(said.map(s=>s[1]),['Stopped.']);
});
test('after the Brain stops a task, a note does not bring back an older one, and the next starts without the old notes',async t=>{
    const {system}=setup(t);const started=[];let finish;
    system.task.performTask=objective=>{started.push(objective);return new Promise(resolve=>{finish=resolve;});};
    await system.startDirective({objective:'Gather wood'},'Player');finish({work_done:true});await system.activeTask;
    await system.startDirective({objective:'Mine iron'},'Player');
    await system.apply(call('injectNote',{note:'Use the stone pickaxe'}),'Player');
    await system.apply(call('stopTask'),'Player');finish({work_done:false});await system.activeTask;
    assert.deepEqual([system.lastDirective.objective,system.lastDirective.outcome],['Mine iron','stopped']);
    assert.deepEqual(system.queue.drain(),[]);
    await system.apply(call('injectNote',{note:'The player is at the spawn'}),'Player');
    assert.deepEqual(started,['Gather wood','Mine iron']);
});
test('a note a job ends without reading goes back to the Brain, and never to the next job',async t=>{
    const {system}=setup(t,[turn(call('wait'))]);const read=[];let finish,fail;
    system.task.performTask=()=>{read.push(...system.queue.drain());return new Promise((resolve,reject)=>{finish=resolve;fail=reject;});};
    system.onSpawn();
    await system.startDirective({objective:'Gather wood'},'Player');
    await system.apply(call('injectNote',{note:'Birch will do too'}),'Player');
    finish({work_done:true});await system.activeTask;
    assert.match(system.pendingWake.message,/Task done:.*before it read this from you: Birch will do too/s);
    await system.startDirective({objective:'Mine iron'},'Player');
    assert.deepEqual(read,[],'the next job starts with no note of the last one');
    finish({work_done:true});await system.activeTask;
    assert.doesNotMatch(system.pendingWake.message,/before it read/);
    // One that ends in an error is no different.
    t.mock.method(console,'warn',()=>{});
    await system.startDirective({objective:'Build a hut'},'Player');
    await system.apply(call('injectNote',{note:'Out of stone'}),'Player');
    fail(new Error('No answer'));await system.activeTask;
    assert.match(system.pendingWake.message,/Task error: No answer\n.*before it read this from you: Out of stone/);
    assert.equal(system.queue.hasItems(),false);
});
test('a note that comes as a job is winding up is no longer for that job',async t=>{
    const {system,agent}=setup(t);const started=[];let finish;
    system.task.performTask=(objective,briefing)=>{started.push([objective,briefing]);return new Promise(resolve=>{finish=resolve;});};
    await system.startDirective({objective:'Gather wood'},'Player');
    let said;agent.routeResponse=()=>new Promise(resolve=>{said=resolve;});
    finish({work_done:false,chat_response:'There is no wood here.'});await settle();
    assert.ok(system.activeTask&&!system.currentDirective,'the job is over, and what it had to say is still being said');
    const noted=system.apply(call('injectNote',{note:'Birch will do too'}),'Player');
    agent.routeResponse=()=>Promise.resolve();said();
    assert.equal(await noted,'Task assigned.');
    assert.deepEqual(started.at(-1),['Gather wood','Birch will do too'],'the job is taken up again with the note, as it is after its end');
    finish({work_done:true});await system.activeTask;
});
test('a note with no job to read it is not said to be queued, and is kept for none',async t=>{
    const {system}=setup(t);
    assert.match(await system.apply(call('injectNote',{note:'The player is at the spawn'}),'Player'),/No job is under way/);
    assert.equal(system.queue.hasItems(),false);
});
test('decision triage ignores confident unrelated chat and uncertainty falls back to Brain',async t=>{
    const {system,agent,counts}=setup(t,[turn(call('wait'))]);
    agent.decisions={enabled:true,config:{min_probability:0.85},triage:()=>Promise.resolve({addressed:0.01})};
    await system.handleMessage('Player','Conversation with someone else');assert.equal(counts().brainCalls,0);
    agent.decisions.triage=()=>Promise.resolve(null);
    await system.handleMessage('Player','An uncertain request');assert.equal(counts().brainCalls,1);
});
test('confident continue checks skip three routine Brain calls then require supervision',async t=>{
    const {system,agent,counts}=setup(t,[turn(call('wait'))]);let decisionCalls=0;
    agent.decisions={enabled:true,taskStatus:()=>{decisionCalls++;return Promise.resolve('continue');}};
    system.onSpawn();system.currentDirective={objective:'Gather wood',source:'Player'};
    for(let i=0;i<4;i++) {
        system.wake('Player','Periodic status: mining');clearTimeout(system.wakeTimer);system.wakeTimer=null;
        await system.flushWake();if(i<3) assert.equal(counts().brainCalls,0);
    }
    assert.equal(decisionCalls,4);assert.equal(counts().brainCalls,1);
});
test('addressed stop uses the actual bot name and never needs inference',async t=>{
    const {system,counts,said}=setup(t);
    await system.handleMessage('Player','TestBot, stop!');
    assert.equal(counts().brainCalls,0);assert.equal(counts().stops,1);assert.equal(said[0][1],'Stopped.');
});
test('a failed goal check prevents the rest of a completion announcement batch',async t=>{
    const {system,said}=setup(t,[turn(call('completeGoal',{name:'logs'}),call('say',{message:'All done!'})),turn(call('say',{message:'I still need five logs.'}),call('wait'))]);
    system.brain.goals.addGoal('logs','',1,[],{item:'oak_log',count:5});
    await system.handleMessage('Player','Are you done?');
    assert.deepEqual(said.map(s=>s[1]),['I still need five logs.']);
    assert.ok(system.brain.message_history.some(m=>m.role==='tool'&&m.content.startsWith('NOT executed')));
});
test('a stale Brain response after cancellation cannot launch work',async t=>{
    const {system,agent}=setup(t);let release;
    agent.prompter.handleRequest=()=>new Promise(resolve=>{release=resolve;});
    const pending=system.handleMessage('Player','Mine');await settle();system.cancelTask();
    release(turn(call('directTask',{objective:'Mine'})));await pending;assert.equal(system.currentDirective,null);assert.equal(system.activeTask,null);
});
test('every call of a Brain reply that is not used has a result in the conversation, as providers require',async t=>{
    const {system,agent}=setup(t);let release,overtaken=false;
    agent.prompter.handleRequest=()=>new Promise(resolve=>{release=resolve;});
    const reply=()=>turn(call('directTask',{objective:'Mine'}),call('say',{message:'On it.'}));
    const open=()=>{
        const results=system.brain.message_history.filter(m=>m.role==='tool').map(m=>m.content);
        const calls=system.brain.message_history.flatMap(m=>m.tool_calls??[]);
        return {calls:calls.length,results};
    };
    const stopped=system.handleMessage('Player','Mine');await settle();system.cancelTask();release(reply());await stopped;
    assert.deepEqual(open(),{calls:2,results:Array(2).fill('Cancelled before execution.')});
    // Another bot said more while the Brain was answering it, so that answer is dropped for the next one.
    const dropped=system.handleMessage('OtherBot','Mine',()=>overtaken);await settle();overtaken=true;release(reply());await dropped;
    assert.deepEqual(open(),{calls:4,results:Array(4).fill('Cancelled before execution.')});
    assert.equal(system.currentDirective,null);
});
test('stop during replacement shutdown cannot launch the queued replacement task',async t=>{
    const {system}=setup(t,[turn(call('directTask',{objective:'Mine iron instead',replace:true}))]);
    let finish,starts=0;
    system.task.performTask=()=>{starts++;return new Promise(resolve=>{finish=resolve;});};
    await system.startDirective({objective:'Gather wood'},'Player');
    const replacement=system.handleMessage('Player','Mine iron instead');await settle();
    await system.handleMessage('Player','stop');finish({work_done:false});await replacement;
    assert.equal(starts,1);assert.equal(system.currentDirective,null);
});
test('stop invalidates an outstanding decision check before it can wake Brain',async t=>{
    const {system,agent,counts}=setup(t,[turn(call('wait'))]);let finish;
    agent.decisions={enabled:true,taskStatus:()=>new Promise(resolve=>{finish=resolve;})};
    system.onSpawn();system.currentDirective={objective:'Mine',source:'Player'};system.gatedChecks=3;
    system.pendingWake={source:'Player',message:'Periodic status: mining'};
    const pending=system.flushWake();system.cancelTask();finish('continue');await pending;
    assert.equal(counts().brainCalls,0);
});
test('an RP completion generated before stop is never delivered afterwards',async t=>{
    const {system,agent,said}=setup(t);let finish;agent.prompter.profile.use_rp_agent=true;
    system.rp.transform=()=>new Promise(resolve=>{finish=resolve;});
    const pending=system.say('Player','Done with the old task.',true);
    await system.handleMessage('Player','stop');finish('Old completion.');await pending;
    assert.deepEqual(said.map(s=>s[1]),['Stopped.']);
});
test('a Brain that only stops the task is asked what comes next, so a change of mind gets its new job',async t=>{
    const {system,counts}=setup(t,[turn(call('stopTask'),call('removeGoal',{name:'stone'})),turn(call('directTask',{objective:'Craft a chest'}))]);
    const started=[];let finish;
    system.task.performTask=objective=>{started.push(objective);return new Promise(resolve=>{finish=resolve;});};
    const cancel=system.task.cancelTask.bind(system.task);
    system.task.cancelTask=()=>{cancel();finish({work_done:false});};
    system.brain.goals.addGoal('stone','Mine sixty stone');
    await system.startDirective({objective:'Mine sixty stone'},'Player');
    await system.handleMessage('Player','Forget the stone. Craft a chest.');
    assert.deepEqual(started,['Mine sixty stone','Craft a chest']);
    assert.equal(system.currentDirective.objective,'Craft a chest');assert.equal(counts().brainCalls,2);
});
test('a Brain that stops the task and answers the player in one reply is not asked again',async t=>{
    const {system,said,counts}=setup(t,[turn(call('stopTask'),call('say',{message:'Stopped mining.'}))]);
    system.task.performTask=()=>new Promise(()=>{});
    await system.startDirective({objective:'Mine sixty stone'},'Player');
    await system.handleMessage('Player','That is enough stone, thanks.');
    assert.equal(system.currentDirective,null);assert.equal(counts().brainCalls,1);assert.deepEqual(said.map(s=>s[1]),['Stopped mining.']);
});
test('a Task that calls stop while working its job goes on with the job',async t=>{
    const {system,agent,counts}=setup(t,[turn(call('directTask',{objective:'Cancel the mining. Craft a chest.'}))],
        [turn(call('stop')),turn(call('taskDone',{summary:'Crafted a chest'}))]);
    Object.assign(agent,{clearBotLogs:()=>{}});agent.actions.cancelResume=()=>{};
    agent.self_prompter={handleUserPromptedCmd:()=>{},isActive:()=>false};
    await system.handleMessage('Player','Forget the stone. Craft a chest.');await system.activeTask;
    assert.equal(system.lastDirective.outcome,'done');assert.deepEqual(counts(),{brainCalls:1,taskCalls:2,stops:1});
});
test('near-identical instructions become context while a task is running',async t=>{
    const {system,agent}=setup(t);let finish;
    system.task.performTask=()=>new Promise(resolve=>{finish=resolve;});
    await system.startDirective({objective:'collect oak logs'},'Player');
    const result=await system.startDirective({objective:'collect oak logs',briefing:'Use the tree beside me'},'Player');
    assert.match(result,/without restarting/);assert.equal(system.queue.hasItems(),true);
    finish({work_done:true});await system.activeTask;assert.equal(system.lastDirective.outcome,'done');
});
/** A system at a job that goes on until it is stopped, and the objectives it began with each. */
async function atWork(t,objective) {
    const work=setup(t),begun=[];
    work.system.task.performTask=(what,briefing)=>{
        begun.push([what,briefing]);work.system.task.cancelJob=false;
        return new Promise(resolve=>{work.system.task.cancelTask=()=>{work.system.task.cancelJob=true;resolve({work_done:false});};});
    };
    await work.system.startDirective({objective},'Player');
    return {...work,begun,notes:()=>work.system.queue.drain().map(({message})=>message)};
}
test('a different job takes the place of the one under way, whole, and the Brain is told what it replaced',async t=>{
    for(const [now,next] of [
        ['Find sheep in the grassland and bring back three white wool','Kill the pig beside you and eat the porkchop'],
        ['Shelter for the night right here, then stay in until morning','Get away from the creeper: walk twenty blocks to the east'],
    ]) {
        const {system,begun,notes,counts}=await atWork(t,now);
        const result=await system.startDirective({objective:next,briefing:'Hunger is 6.',constraints:'Stay on land.'},'Player');
        assert.deepEqual(begun,[[now,''],[next,'Hunger is 6.\nStay on land.']]);
        assert.equal(system.currentDirective.objective,next);assert.equal(counts().stops,1);assert.deepEqual(notes(),[]);
        assert.ok(result.includes(now),result);
    }
});
test('the same job in other words, or more about it, goes to the one under way, whole',async t=>{
    for(const [now,next] of [
        ['Shelter for the night right here, then stay in until morning','Stay in the shelter right here until morning, then report'],
        ['Kill the zombie in front of you, then eat','Kill the zombie in front of you and the skeleton behind it, then eat'],
        ['Убей зомби перед собой, потом поешь','Убей зомби перед собой и скелета за ним, потом поешь'],
    ]) {
        const {system,begun,notes,counts}=await atWork(t,now);
        const result=await system.startDirective({objective:next,briefing:'Health is 9.',constraints:'Do not chase.'},'Player');
        assert.equal(begun.length,1);assert.equal(counts().stops,0);assert.match(result,/without restarting/);
        assert.deepEqual(notes(),[`${next}\nHealth is 9.\nDo not chase.`]);
    }
});
test('a different job goes to the one under way too when it is not to replace it',async t=>{
    const {system,begun,notes,counts}=await atWork(t,'Shelter for the night right here, then stay in until morning');
    await system.startDirective({objective:'At first light, find sheep and take three white wool',briefing:'They were east of here.',replace:false},'Player');
    assert.equal(begun.length,1);assert.equal(counts().stops,0);
    assert.deepEqual(notes(),['At first light, find sheep and take three white wool\nThey were east of here.']);
});
test('completion produces one supervision event and idle tick schedules no new requests',async t=>{
    const {system,counts}=setup(t,[turn(call('directTask',{objective:'Check'})),turn(call('say',{message:'Done.'}),call('wait'))],[turn(call('taskDone',{summary:'Checked'}))]);
    system.onSpawn();await system.handleMessage('Player','Check');await system.activeTask;
    clearTimeout(system.wakeTimer);system.wakeTimer=null;await system.flushWake();
    for(let i=0;i<100;i++) system.tick();
    assert.equal(counts().brainCalls,2);assert.equal(system.pendingWake,null);
});
test('repeated failed reassignments without observed progress are bounded',async t=>{
    const {system,said}=setup(t);
    system.task.performTask=()=>Promise.resolve({work_done:false,blocked:true});
    for(let i=0;i<5;i++) {await system.startDirective({objective:'mine unreachable iron'},'Player');await system.activeTask;}
    assert.match(said.map(s=>s[1]).join(' '),/paused repeated attempts/);assert.equal(system.currentDirective,null);
});
test('state saves atomically and restores durable goals, notes and same-world locations',async t=>{
    const {system,agent}=setup(t);const dir=mkdtempSync(path.join(tmpdir(),'ce-history-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    agent.memory_bank={getJson:()=>({home:[1,64,2]}),loadJson:value=>{agent.restored=value;}};
    const history=new History(agent);history.memory_fp=path.join(dir,'memory.json');agent.history=history;
    system.brain.goals.addGoal('iron tools');system.rp.playerNotes.Player='Likes brief replies.';
    await history.save();const data=JSON.parse(readFileSync(history.memory_fp));
    assert.equal(data.agent_system.version,1);system.brain.goals.goals=[];history.load();system.onSpawn();
    assert.equal(system.brain.goals.active()[0].name,'iron tools');assert.deepEqual(agent.restored,{home:[1,64,2]});
    agent.restored=null;agent.bot.worldIdentity='world-b';system.restore(data.agent_system);system.onSpawn();assert.equal(agent.restored,null);
});
test('each player request receives an error reply, while repeated supervision replies are suppressed', async t => {
    const {system, agent, said} = setup(t);
    agent.prompter.handleRequest = async () => { throw new Error('Andy temporarily unavailable'); };

    await system.handleMessage('Player', 'First question');
    await system.handleMessage('Player', 'Second question');
    await system.handleMessage('Player', '[Supervision event] Status update');

    assert.equal(said.length, 2);
    assert.match(said[0][1], /try again shortly/);
    assert.equal(said[0][1], said[1][1]);
});
/** A system on a clock of its own whose Brain fails at every request until `up` is set, and then waits. */
function failingBrain(t) {
    t.mock.timers.enable({apis:['Date','setTimeout']});t.mock.method(console,'warn',()=>{});
    const work=setup(t),asked=[],state={up:false};
    work.agent.prompter.handleRequest=(role,turns)=>{
        asked.push(turns.at(-1).content);
        return state.up?Promise.resolve(turn(call('wait'))):Promise.reject(new Error('HTTP 503'));
    };
    work.system.onSpawn();
    const pass=async seconds=>{for(let i=0;i<seconds;i++) {t.mock.timers.tick(1000);work.system.tick();for(let j=0;j<30;j++) await Promise.resolve();}};
    return {...work,asked,state,pass};
}
test('what the Brain could not be told, since its request failed, it is told again until it answers',async t=>{
    const {system,said,asked,state,pass}=failingBrain(t);
    system.wake('Player','Task done: {"work_done":true}');await pass(25);
    assert.equal(asked.length,1);
    await pass(10);assert.equal(asked.length,2);
    state.up=true;
    await pass(65);assert.equal(asked.length,3);
    assert.match(asked[2],/^Player: \[Supervision event\] .*failed.*Task done/);
    assert.equal(asked[2].match(/Supervision event/g).length,1);
    assert.equal(said.length,1,'the player hears of it once');
    await pass(900);assert.equal(asked.length,3);
});
test('a Brain that keeps failing is told again a few times and then no more',async t=>{
    const {system,said,asked,pass}=failingBrain(t);
    system.wake('Player','Task done: {"work_done":true}');await pass(3600);
    assert.equal(asked.length,5);assert.equal(said.length,1);
});
test('a stop, or an answer to the player, ends the telling again',async t=>{
    for(const stop of [true,false]) {
        const {system,asked,state,pass}=failingBrain(t);
        system.wake('Player','Task done: {"work_done":true}');await pass(2);
        state.up=true;
        await system.handleMessage('Player',stop?'stop':'How is it going?');
        const before=asked.length;
        await pass(600);assert.equal(asked.length,before);
        t.mock.timers.reset();t.mock.restoreAll();
    }
});
test('a timed check that failed is not told again, since the next one asks anyway',async t=>{
    const {system,asked,pass}=failingBrain(t);
    system.wake('Player','Periodic status: mining.');await pass(600);
    assert.equal(asked.length,1);
});
test('Brain receives recent conversation restored from memory before it has been summarized', async t => {
    const {system, agent} = setup(t);
    const dir = mkdtempSync(path.join(tmpdir(), 'ce-brain-memory-'));
    t.after(() => rmSync(dir, {recursive: true, force: true}));
    const history = new History(agent);
    history.memory_fp = path.join(dir, 'memory.json');
    agent.history = history;
    const priorTurn = {role: 'user', content: 'Player: Remember the passphrase cobalt lantern.'};
    writeFileSync(history.memory_fp, JSON.stringify({memory: '', turns: [priorTurn]}));
    history.load();
    system.onSpawn();

    let request;
    agent.prompter.handleRequest = async (role, turns) => {
        assert.equal(role, 'brain');
        request = structuredClone(turns);
        return ['cobalt lantern', []];
    };
    await system.handleMessage('Player', 'What passphrase did I ask you to remember?');

    assert.deepEqual(request[0], priorTurn);
    assert.match(request.at(-1).content, /What passphrase/);
});
test('restart reassesses a saved objective against fresh inventory instead of replaying work',async t=>{
    const {system,agent,said,counts}=setup(t,[turn(call('completeGoal',{name:'logs'}),call('say',{message:'The logs are already here.'}),call('wait'))]);
    agent.bot.inventory.items=()=>[{name:'oak_log',count:3}];
    system.brain.goals.addGoal('logs','',1,[],{item:'oak_log',count:3});
    const state={...system.snapshot(),directive:{id:'old',objective:'Collect three logs',source:'Player'}};
    system.restore(state);system.onSpawn();
    assert.equal(system.currentDirective,null);assert.equal(counts().taskCalls,0);
    clearTimeout(system.wakeTimer);system.wakeTimer=null;await system.flushWake();
    assert.equal(system.brain.goals.getGoal('logs').status,'completed');assert.equal(counts().taskCalls,0);
    assert.equal(said[0][1],'The logs are already here.');
    system.restore({...state,scope:'other-world'});system.onSpawn();assert.equal(system.pendingWake,null);
});
test('RP retains player notes and cannot discard a required reply when empty or unavailable',async t=>{
    const {system,agent}=setup(t);agent.prompter.profile.use_rp_agent=true;
    agent.prompter.handleRequest=()=>Promise.resolve(['{"chat_response":"","internal_notes":"Likes clear updates."}',[]]);
    assert.equal(await system.rp.transform('The table is ready.','Player'),'The table is ready.');
    assert.equal(system.snapshot().notes.Player,'Likes clear updates.');
    agent.prompter.handleRequest=()=>Promise.reject(new Error('offline'));
    assert.equal(await system.rp.transform('A tool is missing.','Player'),'A tool is missing.');
});
test('role-separated replay consumes deterministic records and fails clearly when exhausted',async t=>{
    const dir=mkdtempSync(path.join(tmpdir(),'ce-replay-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const file=path.join(dir,'turns.json');writeFileSync(file,JSON.stringify([{role:'brain',calls:[call('wait')]},{role:'task',text:'done'}]));
    const replay=new Replay(file);
    assert.equal((await replay.sendToolRequest([], '',[],null,{role:'task'}))[0],'done');
    assert.equal((await replay.sendToolRequest([], '',[],null,{role:'brain'}))[1][0].name,'wait');
    assert.throws(()=>replay.sendToolRequest([], '',[],null,{role:'task'}),/exhausted/);
});
test('a delayed replay turn aborts promptly instead of holding a cancelled task open',async t=>{
    const dir=mkdtempSync(path.join(tmpdir(),'ce-replay-abort-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const file=path.join(dir,'turns.json');writeFileSync(file,JSON.stringify([{role:'task',delay_ms:10000,text:'late'}]));
    const replay=new Replay(file),controller=new AbortController();
    const pending=replay.sendToolRequest([], '',[],null,{role:'task',signal:controller.signal});
    controller.abort(new Error('Cancelled test turn'));await assert.rejects(pending,/Cancelled test turn/);
});
test('unreadable saved memory is preserved and does not crash the bot',t=>{
    const {agent}=setup(t);const dir=mkdtempSync(path.join(tmpdir(),'ce-corrupt-history-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const history=new History(agent);history.memory_fp=path.join(dir,'memory.json');
    writeFileSync(history.memory_fp,'{broken');
    assert.equal(history.load(),null);assert.deepEqual(history.getHistory(),[]);
    const backup=readdirSync(dir).find(f=>f.startsWith('memory.json.corrupt-'));
    assert.ok(backup);assert.equal(readFileSync(path.join(dir,backup),'utf8'),'{broken');
});
// Nothing waits for a task's end but the next task, so an error there would reach no one and end the process.
test('a save that fails after a task is logged, and the next task still starts',async t=>{
    const logged=t.mock.method(console,'error',()=>{});
    const {system,agent}=setup(t,[],[turn(call('taskDone',{summary:'Status checked'})),turn(call('taskDone',{summary:'Checked again'}))]);
    // the save at the task's end, not the ones the task makes on the way, which fail the task itself
    agent.history.save=()=>system.activeTask?Promise.resolve():Promise.reject(new Error('disk is full'));
    await system.startDirective({objective:'Check status'},'Player');
    await assert.doesNotReject(system.activeTask);
    assert.equal(system.lastDirective.outcome,'done');assert.equal(system.activeTask,null);
    assert.match(logged.mock.calls.map(({arguments:args})=>args.join(' ')).join('\n'),/disk is full/);
    assert.equal(await system.startDirective({objective:'Look around'},'Player'),'Task assigned.');
    await system.activeTask;
});
test('a failed task whose reply cannot be sent does not end the process',async t=>{
    t.mock.method(console,'error',()=>{});t.mock.method(console,'warn',()=>{});
    const {system,agent,saved}=setup(t);
    agent.routeResponse=()=>Promise.reject(new Error('chat failed'));
    await system.startDirective({objective:'Check status'},'Player');
    await assert.doesNotReject(system.activeTask);
    assert.equal(system.lastDirective.outcome,'blocked');assert.equal(saved.length,1,'history is saved all the same');
});

/** The messages Anthropic's API is sent for this history. */
async function anthropicMessages(history) {
    let sent;
    await sendToolRequest({model_name:'claude-test',anthropic:{messages:{create:body=>{sent=body.messages;return Promise.resolve({content:[{type:'text',text:'ok'}],stop_reason:'end_turn'});}}}},history,'system');
    return sent;
}
/** What Anthropic refuses a request for: calls whose results are not the very next messages. */
function unansweredCalls(messages) {
    return messages.flatMap((message,i)=>{
        const calls=Array.isArray(message.content)?message.content.filter(part=>part.type==='tool_use').map(part=>part.id):[];
        const answered=[];
        for(const next of messages.slice(i+1)) {
            const results=Array.isArray(next.content)?next.content.filter(part=>part.type==='tool_result'):[];
            if(!results.length) break;
            answered.push(...results.map(result=>result.tool_use_id));
        }
        return calls.filter(id=>!answered.includes(id));
    });
}
test('a death while the Brain\'s calls are carried out is told before them, so each result still follows its call',async t=>{
    const {system,agent}=setup(t,[turn(call('addGoal',{name:'logs'}),call('say',{message:'On it'}),call('wait'))]);
    let deaths=0;
    // The bot dies twice while the second of three calls is carried out.
    agent.routeResponse=async()=>{await system.recordWorldEvent(`You died ${++deaths}`);await system.recordWorldEvent(`You died ${++deaths}`);};
    await system.handleMessage('Player','Get wood');
    const history=system.brain.message_history;
    assert.deepEqual(history.slice(0,7).map(({role,content})=>role==='system'?content:role),['user','You died 1','You died 2','assistant','tool','tool','tool']);
    assert.deepEqual(unansweredCalls(await anthropicMessages(history)),[]);
});
test('a note with none of the Brain\'s calls open goes at the end, where it happened',async t=>{
    const {system}=setup(t,[turn(call('directTask',{objective:'Check status'}))],[turn(call('taskDone',{summary:'Status checked'}))]);
    await system.recordWorldEvent('You died before anything');
    assert.equal(system.brain.message_history.at(-1).content,'You died before anything');
    await system.handleMessage('Player','Check status');await system.activeTask;
    await system.recordWorldEvent('You died after it');
    assert.equal(system.brain.message_history.at(-1).content,'You died after it');
    assert.deepEqual(unansweredCalls(await anthropicMessages(system.brain.message_history)),[]);
});
