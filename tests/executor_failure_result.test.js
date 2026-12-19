import test from 'node:test';
import assert from 'node:assert/strict';
import { ExecutorCodeAgent } from '../src/agent/agents/executor.js';
import { setSettings } from '../src/agent/settings.js';

test('code action failure remains a failure and is not retried after possible world changes', async () => {
    setSettings({building_tools:true,allow_insecure_coding:true});
    let requests=0, executions=0;
    const agent={bot:{interrupt_code:false},prompter:{profile:{},requestTools:()=>{
        requests++;
        return Promise.resolve([JSON.stringify({is_complete:true,function_body:'throw new Error("failed");'}),[]]);
    }},actions:{runAction:()=>{executions++;return Promise.resolve({status:'failed',text:'pos.floored is not a function',code:'error'});}}};
    const result=await new ExecutorCodeAgent(agent).executeTask('inspect','');
    assert.equal(result.status,'failed');
    assert.match(result.text,/pos\.floored/);
    assert.equal(requests,1);
    assert.equal(executions,1);
});
